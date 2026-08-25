use serde::{Deserialize, Serialize};
use sqlx::{Row, SqlitePool};
use tauri::State;
use tauri_plugin_sql::{DbInstances, DbPool};

use crate::domain::{transition_plan, DecisionPhase, TaskState, TransitionInput};

const DATABASE_URL: &str = "sqlite:scrub.db";

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AtomicTransitionInput {
    task_id: String,
    to_state: TaskState,
    phase: DecisionPhase,
    local_date: String,
    requested_today_order: Option<i64>,
    decision_id: String,
    at: String,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DecisionRecord {
    id: String,
    task_id: String,
    local_date: String,
    phase: String,
    from_state: String,
    to_state: String,
    created_at: String,
    reverts_decision_id: Option<String>,
    previous_today_date: Option<String>,
    previous_today_order: Option<i64>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AtomicUndoInput {
    decision_id: String,
    undo_id: String,
    local_date: String,
    at: String,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AtomicTouchInput {
    trickle_id: String,
    touch_id: String,
    mode: String,
    next_step: Option<String>,
    at: String,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct OnboardingTaskInput {
    id: String,
    title: String,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AtomicOnboardingInput {
    tasks: Vec<OnboardingTaskInput>,
    trickle_id: String,
    direction: String,
    next_step: String,
    at: String,
}

async fn sqlite_pool(instances: &State<'_, DbInstances>) -> Result<SqlitePool, String> {
    let databases = instances.0.read().await;
    match databases.get(DATABASE_URL) {
        Some(DbPool::Sqlite(pool)) => Ok(pool.clone()),
        _ => Err("Scrub database is not loaded".into()),
    }
}

fn database_error(error: sqlx::Error) -> String {
    format!("database operation failed: {error}")
}

#[tauri::command]
pub async fn transition_task_atomic(
    instances: State<'_, DbInstances>,
    input: AtomicTransitionInput,
) -> Result<DecisionRecord, String> {
    let pool = sqlite_pool(&instances).await?;
    transition_task(pool, input).await
}

async fn transition_task(
    pool: SqlitePool,
    input: AtomicTransitionInput,
) -> Result<DecisionRecord, String> {
    let mut transaction = pool.begin().await.map_err(database_error)?;
    let task = sqlx::query("SELECT state,today_date,today_order,revision FROM tasks WHERE id=?")
        .bind(&input.task_id)
        .fetch_optional(&mut *transaction)
        .await
        .map_err(database_error)?
        .ok_or_else(|| "Task not found".to_string())?;

    let from_state_text: String = task.try_get("state").map_err(database_error)?;
    let from_state = TaskState::try_from(from_state_text.as_str())?;
    let previous_today_date: Option<String> = task.try_get("today_date").map_err(database_error)?;
    let previous_today_order: Option<i64> = task.try_get("today_order").map_err(database_error)?;
    let previous_revision: i64 = task.try_get("revision").map_err(database_error)?;
    let plan = transition_plan(TransitionInput {
        from_state,
        to_state: input.to_state,
        phase: input.phase,
        current_today_date: previous_today_date.clone(),
        current_today_order: previous_today_order,
        local_date: input.local_date.clone(),
        requested_today_order: input.requested_today_order,
    })?;

    let updated = sqlx::query(
        "UPDATE tasks SET state=?,today_date=?,today_order=?,updated_at=?,completed_at=?,deleted_at=?,revision=revision+1 WHERE id=? AND revision=?",
    )
    .bind(input.to_state.as_str())
    .bind(&plan.today_date)
    .bind(plan.today_order)
    .bind(&input.at)
    .bind(plan.mark_completed.then_some(input.at.as_str()))
    .bind(plan.mark_deleted.then_some(input.at.as_str()))
    .bind(&input.task_id)
    .bind(previous_revision)
    .execute(&mut *transaction)
    .await
    .map_err(database_error)?;
    if updated.rows_affected() != 1 {
        return Err("Task changed while the decision was being saved".into());
    }

    sqlx::query(
        "INSERT INTO decisions (id,task_id,local_date,phase,from_state,to_state,created_at,reverts_decision_id,previous_today_date,previous_today_order,task_revision) VALUES (?,?,?,?,?,?,?,NULL,?,?,?)",
    )
    .bind(&input.decision_id)
    .bind(&input.task_id)
    .bind(&input.local_date)
    .bind(input.phase.as_str())
    .bind(from_state.as_str())
    .bind(input.to_state.as_str())
    .bind(&input.at)
    .bind(&previous_today_date)
    .bind(previous_today_order)
    .bind(previous_revision + 1)
    .execute(&mut *transaction)
    .await
    .map_err(database_error)?;
    transaction.commit().await.map_err(database_error)?;

    Ok(DecisionRecord {
        id: input.decision_id,
        task_id: input.task_id,
        local_date: input.local_date,
        phase: input.phase.as_str().into(),
        from_state: from_state.as_str().into(),
        to_state: input.to_state.as_str().into(),
        created_at: input.at,
        reverts_decision_id: None,
        previous_today_date,
        previous_today_order,
    })
}

#[tauri::command]
pub async fn undo_decision_atomic(
    instances: State<'_, DbInstances>,
    input: AtomicUndoInput,
) -> Result<DecisionRecord, String> {
    let pool = sqlite_pool(&instances).await?;
    undo_decision(pool, input).await
}

async fn undo_decision(pool: SqlitePool, input: AtomicUndoInput) -> Result<DecisionRecord, String> {
    let mut transaction = pool.begin().await.map_err(database_error)?;
    let decision = sqlx::query(
        "SELECT task_id,from_state,to_state,created_at,previous_today_date,previous_today_order,task_revision FROM decisions WHERE id=?",
    )
    .bind(&input.decision_id)
    .fetch_optional(&mut *transaction)
    .await
    .map_err(database_error)?
    .ok_or_else(|| "Decision not found".to_string())?;

    let task_id: String = decision.try_get("task_id").map_err(database_error)?;
    let from_state_text: String = decision.try_get("from_state").map_err(database_error)?;
    let to_state_text: String = decision.try_get("to_state").map_err(database_error)?;
    let decision_at: String = decision.try_get("created_at").map_err(database_error)?;
    let previous_today_date: Option<String> = decision
        .try_get("previous_today_date")
        .map_err(database_error)?;
    let previous_today_order: Option<i64> = decision
        .try_get("previous_today_order")
        .map_err(database_error)?;
    let task_revision: Option<i64> = decision.try_get("task_revision").map_err(database_error)?;
    let from_state = TaskState::try_from(from_state_text.as_str())?;

    let updated = sqlx::query(
        "UPDATE tasks SET state=?,today_date=?,today_order=?,updated_at=?,completed_at=?,deleted_at=?,revision=revision+1 WHERE id=? AND state=? AND ((? IS NOT NULL AND revision=?) OR (? IS NULL AND updated_at=?))",
    )
    .bind(from_state.as_str())
    .bind(&previous_today_date)
    .bind(previous_today_order)
    .bind(&input.at)
    .bind((from_state == TaskState::Done).then_some(input.at.as_str()))
    .bind((from_state == TaskState::Deleted).then_some(input.at.as_str()))
    .bind(&task_id)
    .bind(&to_state_text)
    .bind(task_revision)
    .bind(task_revision)
    .bind(task_revision)
    .bind(decision_at)
    .execute(&mut *transaction)
    .await
    .map_err(database_error)?;
    if updated.rows_affected() != 1 {
        return Err("This decision can no longer be undone because the task changed".into());
    }

    sqlx::query(
        "INSERT INTO decisions (id,task_id,local_date,phase,from_state,to_state,created_at,reverts_decision_id,previous_today_date,previous_today_order,task_revision) VALUES (?,?,?,?,?,?,?,?,?,?,NULL)",
    )
    .bind(&input.undo_id)
    .bind(&task_id)
    .bind(&input.local_date)
    .bind("undo")
    .bind(&to_state_text)
    .bind(from_state.as_str())
    .bind(&input.at)
    .bind(&input.decision_id)
    .bind(Option::<String>::None)
    .bind(Option::<i64>::None)
    .execute(&mut *transaction)
    .await
    .map_err(database_error)?;
    transaction.commit().await.map_err(database_error)?;

    Ok(DecisionRecord {
        id: input.undo_id,
        task_id,
        local_date: input.local_date,
        phase: "undo".into(),
        from_state: to_state_text,
        to_state: from_state.as_str().into(),
        created_at: input.at,
        reverts_decision_id: Some(input.decision_id),
        previous_today_date: None,
        previous_today_order: None,
    })
}

#[tauri::command]
pub async fn touch_trickle_atomic(
    instances: State<'_, DbInstances>,
    input: AtomicTouchInput,
) -> Result<(), String> {
    let pool = sqlite_pool(&instances).await?;
    touch_trickle(pool, input).await
}

async fn touch_trickle(pool: SqlitePool, input: AtomicTouchInput) -> Result<(), String> {
    if !matches!(input.mode.as_str(), "progress" | "step_completed") {
        return Err("Unknown Trickle touch mode".into());
    }
    let mut transaction = pool.begin().await.map_err(database_error)?;
    let trickle = sqlx::query("SELECT next_step,revision FROM trickles WHERE id=?")
        .bind(&input.trickle_id)
        .fetch_optional(&mut *transaction)
        .await
        .map_err(database_error)?
        .ok_or_else(|| "Trickle not found".to_string())?;
    let previous: Option<String> = trickle.try_get("next_step").map_err(database_error)?;
    let previous_revision: i64 = trickle.try_get("revision").map_err(database_error)?;
    let next = if input.mode == "step_completed" {
        input.next_step.clone()
    } else {
        previous.clone()
    };
    let updated = sqlx::query("UPDATE trickles SET next_step=?,last_touched_at=?,updated_at=?,revision=revision+1 WHERE id=? AND revision=?")
        .bind(&next)
        .bind(&input.at)
        .bind(&input.at)
        .bind(&input.trickle_id)
        .bind(previous_revision)
        .execute(&mut *transaction)
        .await
        .map_err(database_error)?;
    if updated.rows_affected() != 1 {
        return Err("Trickle changed while the update was being saved".into());
    }
    sqlx::query("INSERT INTO trickle_touches (id,trickle_id,mode,previous_next_step,next_next_step,note,touched_at) VALUES (?,?,?,?,?,NULL,?)")
        .bind(&input.touch_id)
        .bind(&input.trickle_id)
        .bind(&input.mode)
        .bind(&previous)
        .bind(&next)
        .bind(&input.at)
        .execute(&mut *transaction)
        .await
        .map_err(database_error)?;
    transaction.commit().await.map_err(database_error)?;
    Ok(())
}

#[tauri::command]
pub async fn complete_onboarding_atomic(
    instances: State<'_, DbInstances>,
    input: AtomicOnboardingInput,
) -> Result<(), String> {
    let pool = sqlite_pool(&instances).await?;
    complete_onboarding(pool, input).await
}

async fn complete_onboarding(pool: SqlitePool, input: AtomicOnboardingInput) -> Result<(), String> {
    let mut transaction = pool.begin().await.map_err(database_error)?;
    let completed: Option<String> =
        sqlx::query_scalar("SELECT value FROM app_settings WHERE key='onboarding_complete'")
            .fetch_optional(&mut *transaction)
            .await
            .map_err(database_error)?;
    if completed.as_deref() == Some("true") {
        transaction.commit().await.map_err(database_error)?;
        return Ok(());
    }
    for task in &input.tasks {
        sqlx::query("INSERT INTO tasks (id,title,state,today_date,today_order,source,created_at,updated_at,completed_at,deleted_at) VALUES (?,?,'later',NULL,NULL,'onboarding',?,?,NULL,NULL)")
            .bind(&task.id)
            .bind(&task.title)
            .bind(&input.at)
            .bind(&input.at)
            .execute(&mut *transaction)
            .await
            .map_err(database_error)?;
    }
    sqlx::query("INSERT INTO trickles (id,title,next_step,status,last_touched_at,created_at,updated_at) VALUES (?,?,?,'active',NULL,?,?)")
        .bind(&input.trickle_id)
        .bind(&input.direction)
        .bind(&input.next_step)
        .bind(&input.at)
        .bind(&input.at)
        .execute(&mut *transaction)
        .await
        .map_err(database_error)?;
    sqlx::query("INSERT INTO app_settings (key,value) VALUES ('onboarding_complete','true') ON CONFLICT(key) DO UPDATE SET value=excluded.value")
        .execute(&mut *transaction)
        .await
        .map_err(database_error)?;
    transaction.commit().await.map_err(database_error)?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use sqlx::sqlite::SqlitePoolOptions;

    async fn test_pool() -> SqlitePool {
        let pool = SqlitePoolOptions::new()
            .max_connections(1)
            .connect("sqlite::memory:")
            .await
            .unwrap();
        apply_initial_schema(&pool).await;
        sqlx::raw_sql(include_str!("../migrations/0002_decision_integrity.sql"))
            .execute(&pool)
            .await
            .unwrap();
        pool
    }

    async fn apply_initial_schema(pool: &SqlitePool) {
        sqlx::raw_sql(include_str!("../migrations/0001_initial.sql"))
            .execute(pool)
            .await
            .unwrap();
    }

    async fn insert_today_task(pool: &SqlitePool) {
        sqlx::query("INSERT INTO tasks (id,title,state,today_date,today_order,source,created_at,updated_at) VALUES ('task','Write','today','2026-08-25',3,'later','created','before')")
            .execute(pool)
            .await
            .unwrap();
    }

    #[test]
    fn transition_and_undo_are_atomic_and_restore_today_metadata() {
        tauri::async_runtime::block_on(async {
            let pool = test_pool().await;
            insert_today_task(&pool).await;
            let moved = transition_task(
                pool.clone(),
                AtomicTransitionInput {
                    task_id: "task".into(),
                    to_state: TaskState::Later,
                    phase: DecisionPhase::Manual,
                    local_date: "2026-08-25".into(),
                    requested_today_order: None,
                    decision_id: "decision".into(),
                    at: "moved".into(),
                },
            )
            .await
            .unwrap();
            assert_eq!(moved.previous_today_date.as_deref(), Some("2026-08-25"));
            assert_eq!(moved.previous_today_order, Some(3));

            undo_decision(
                pool.clone(),
                AtomicUndoInput {
                    decision_id: "decision".into(),
                    undo_id: "undo".into(),
                    local_date: "2026-08-25".into(),
                    at: "undone".into(),
                },
            )
            .await
            .unwrap();
            let restored = sqlx::query(
                "SELECT state,today_date,today_order,revision FROM tasks WHERE id='task'",
            )
            .fetch_one(&pool)
            .await
            .unwrap();
            assert_eq!(restored.get::<String, _>("state"), "today");
            assert_eq!(restored.get::<String, _>("today_date"), "2026-08-25");
            assert_eq!(restored.get::<i64, _>("today_order"), 3);
            assert_eq!(restored.get::<i64, _>("revision"), 2);
            assert!(undo_decision(
                pool.clone(),
                AtomicUndoInput {
                    decision_id: "decision".into(),
                    undo_id: "undo-again".into(),
                    local_date: "2026-08-25".into(),
                    at: "again".into(),
                },
            )
            .await
            .is_err());
        });
    }

    #[test]
    fn failed_decision_insert_rolls_back_the_task_update() {
        tauri::async_runtime::block_on(async {
            let pool = test_pool().await;
            sqlx::query("INSERT INTO tasks (id,title,state,source,created_at,updated_at) VALUES ('task','Write','later','later','created','before')")
                .execute(&pool)
                .await
                .unwrap();
            sqlx::query("INSERT INTO decisions (id,task_id,local_date,phase,from_state,to_state,created_at) VALUES ('duplicate','task','2026-08-25','morning','later','later','existing')")
                .execute(&pool)
                .await
                .unwrap();
            assert!(transition_task(
                pool.clone(),
                AtomicTransitionInput {
                    task_id: "task".into(),
                    to_state: TaskState::Today,
                    phase: DecisionPhase::Morning,
                    local_date: "2026-08-25".into(),
                    requested_today_order: Some(0),
                    decision_id: "duplicate".into(),
                    at: "attempted".into(),
                },
            )
            .await
            .is_err());
            let state: String = sqlx::query_scalar("SELECT state FROM tasks WHERE id='task'")
                .fetch_one(&pool)
                .await
                .unwrap();
            assert_eq!(state, "later");
            let revision: i64 = sqlx::query_scalar("SELECT revision FROM tasks WHERE id='task'")
                .fetch_one(&pool)
                .await
                .unwrap();
            assert_eq!(revision, 0);
        });
    }

    #[test]
    fn onboarding_is_idempotent() {
        tauri::async_runtime::block_on(async {
            let pool = test_pool().await;
            for suffix in ["first", "retry"] {
                complete_onboarding(
                    pool.clone(),
                    AtomicOnboardingInput {
                        tasks: vec![OnboardingTaskInput {
                            id: format!("task-{suffix}"),
                            title: "Write".into(),
                        }],
                        trickle_id: format!("trickle-{suffix}"),
                        direction: "Writing".into(),
                        next_step: "Draft".into(),
                        at: suffix.into(),
                    },
                )
                .await
                .unwrap();
            }
            let tasks: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM tasks")
                .fetch_one(&pool)
                .await
                .unwrap();
            let trickles: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM trickles")
                .fetch_one(&pool)
                .await
                .unwrap();
            assert_eq!((tasks, trickles), (1, 1));
        });
    }

    #[test]
    fn failed_touch_insert_rolls_back_the_trickle_update() {
        tauri::async_runtime::block_on(async {
            let pool = test_pool().await;
            sqlx::query("INSERT INTO trickles (id,title,next_step,status,created_at,updated_at) VALUES ('trickle','Write','Draft','active','created','before')")
                .execute(&pool)
                .await
                .unwrap();
            sqlx::query("INSERT INTO trickle_touches (id,trickle_id,mode,previous_next_step,next_next_step,touched_at) VALUES ('duplicate','trickle','progress','Draft','Draft','existing')")
                .execute(&pool)
                .await
                .unwrap();
            assert!(touch_trickle(
                pool.clone(),
                AtomicTouchInput {
                    trickle_id: "trickle".into(),
                    touch_id: "duplicate".into(),
                    mode: "step_completed".into(),
                    next_step: Some("Publish".into()),
                    at: "attempted".into(),
                },
            )
            .await
            .is_err());
            let trickle = sqlx::query(
                "SELECT next_step,last_touched_at,revision FROM trickles WHERE id='trickle'",
            )
            .fetch_one(&pool)
            .await
            .unwrap();
            assert_eq!(trickle.get::<String, _>("next_step"), "Draft");
            assert_eq!(trickle.get::<Option<String>, _>("last_touched_at"), None);
            assert_eq!(trickle.get::<i64, _>("revision"), 0);
        });
    }

    #[test]
    fn migration_deduplicates_old_undo_rows_before_adding_the_constraint() {
        tauri::async_runtime::block_on(async {
            let pool = SqlitePoolOptions::new()
                .max_connections(1)
                .connect("sqlite::memory:")
                .await
                .unwrap();
            apply_initial_schema(&pool).await;
            sqlx::query("INSERT INTO tasks (id,title,state,source,created_at,updated_at) VALUES ('task','Write','later','later','created','updated')")
                .execute(&pool)
                .await
                .unwrap();
            sqlx::query("INSERT INTO decisions (id,task_id,local_date,phase,from_state,to_state,created_at) VALUES ('original','task','2026-08-25','morning','later','today','first')")
                .execute(&pool)
                .await
                .unwrap();
            for id in ["undo-1", "undo-2"] {
                sqlx::query("INSERT INTO decisions (id,task_id,local_date,phase,from_state,to_state,created_at,reverts_decision_id) VALUES (?,'task','2026-08-25','undo','today','later','later','original')")
                    .bind(id)
                    .execute(&pool)
                    .await
                    .unwrap();
            }
            sqlx::raw_sql(include_str!("../migrations/0002_decision_integrity.sql"))
                .execute(&pool)
                .await
                .unwrap();
            let undo_count: i64 = sqlx::query_scalar(
                "SELECT COUNT(*) FROM decisions WHERE reverts_decision_id='original'",
            )
            .fetch_one(&pool)
            .await
            .unwrap();
            assert_eq!(undo_count, 1);
            assert!(sqlx::query("INSERT INTO decisions (id,task_id,local_date,phase,from_state,to_state,created_at,reverts_decision_id) VALUES ('undo-3','task','2026-08-25','undo','today','later','again','original')")
                .execute(&pool)
                .await
                .is_err());
        });
    }
}
