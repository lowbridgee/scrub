use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, Copy, Deserialize, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum TaskState {
    Later,
    Today,
    Parking,
    Done,
    Deleted,
}

impl TaskState {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Later => "later",
            Self::Today => "today",
            Self::Parking => "parking",
            Self::Done => "done",
            Self::Deleted => "deleted",
        }
    }
}

impl TryFrom<&str> for TaskState {
    type Error = String;

    fn try_from(value: &str) -> Result<Self, Self::Error> {
        match value {
            "later" => Ok(Self::Later),
            "today" => Ok(Self::Today),
            "parking" => Ok(Self::Parking),
            "done" => Ok(Self::Done),
            "deleted" => Ok(Self::Deleted),
            _ => Err(format!("unknown task state: {value}")),
        }
    }
}

#[derive(Debug, Clone, Copy, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum DecisionPhase {
    Onboarding,
    Morning,
    Midday,
    Evening,
    Recovery,
    Manual,
    Undo,
}

impl DecisionPhase {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Onboarding => "onboarding",
            Self::Morning => "morning",
            Self::Midday => "midday",
            Self::Evening => "evening",
            Self::Recovery => "recovery",
            Self::Manual => "manual",
            Self::Undo => "undo",
        }
    }
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TransitionInput {
    pub from_state: TaskState,
    pub to_state: TaskState,
    pub phase: DecisionPhase,
    pub current_today_date: Option<String>,
    pub current_today_order: Option<i64>,
    pub local_date: String,
    pub requested_today_order: Option<i64>,
}

#[derive(Debug, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct TransitionPlan {
    pub today_date: Option<String>,
    pub today_order: Option<i64>,
    pub mark_completed: bool,
    pub mark_deleted: bool,
}

fn allowed(input: &TransitionInput) -> bool {
    match input.phase {
        DecisionPhase::Morning => {
            input.from_state == TaskState::Later
                && matches!(
                    input.to_state,
                    TaskState::Today | TaskState::Later | TaskState::Deleted
                )
        }
        DecisionPhase::Midday => {
            input.from_state == TaskState::Parking && input.to_state == TaskState::Today
        }
        DecisionPhase::Evening | DecisionPhase::Recovery => {
            matches!(input.from_state, TaskState::Today | TaskState::Parking)
                && matches!(
                    input.to_state,
                    TaskState::Done | TaskState::Later | TaskState::Deleted
                )
        }
        DecisionPhase::Manual => match input.from_state {
            TaskState::Today => matches!(
                input.to_state,
                TaskState::Done | TaskState::Later | TaskState::Deleted
            ),
            TaskState::Parking => matches!(input.to_state, TaskState::Later | TaskState::Deleted),
            TaskState::Later => input.to_state == TaskState::Deleted,
            _ => false,
        },
        DecisionPhase::Undo => true,
        DecisionPhase::Onboarding => input.from_state == TaskState::Later,
    }
}

pub fn transition_plan(input: TransitionInput) -> Result<TransitionPlan, String> {
    if !allowed(&input) {
        return Err(format!(
            "invalid {:?} transition for {:?}",
            input.phase, input.from_state
        ));
    }

    let (today_date, today_order) = if input.to_state == TaskState::Today {
        (
            Some(input.local_date),
            input.requested_today_order.or(input.current_today_order),
        )
    } else if input.from_state == TaskState::Today && input.to_state != TaskState::Done {
        (None, None)
    } else {
        (input.current_today_date, input.current_today_order)
    };

    Ok(TransitionPlan {
        today_date,
        today_order,
        mark_completed: input.to_state == TaskState::Done,
        mark_deleted: input.to_state == TaskState::Deleted,
    })
}

#[tauri::command]
pub fn plan_task_transition(input: TransitionInput) -> Result<TransitionPlan, String> {
    transition_plan(input)
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FlowTask {
    pub state: TaskState,
    pub today_date: Option<String>,
    pub created_local_date: String,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FlowInput {
    pub onboarding_complete: bool,
    pub tasks: Vec<FlowTask>,
    pub morning_completed: bool,
    pub local_date: String,
}

#[derive(Debug, Serialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum LaunchDestination {
    Onboarding,
    Recovery,
    Morning,
    Today,
}

pub fn daily_destination(input: FlowInput) -> LaunchDestination {
    if !input.onboarding_complete {
        return LaunchDestination::Onboarding;
    }
    let needs_recovery = input.tasks.iter().any(|task| match task.state {
        TaskState::Today => task
            .today_date
            .as_deref()
            .is_none_or(|date| date < input.local_date.as_str()),
        TaskState::Parking => task.created_local_date < input.local_date,
        _ => false,
    });
    if needs_recovery {
        LaunchDestination::Recovery
    } else if !input.morning_completed {
        LaunchDestination::Morning
    } else {
        LaunchDestination::Today
    }
}

#[tauri::command]
pub fn resolve_daily_destination(input: FlowInput) -> LaunchDestination {
    daily_destination(input)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn input(from_state: TaskState, to_state: TaskState, phase: DecisionPhase) -> TransitionInput {
        TransitionInput {
            from_state,
            to_state,
            phase,
            current_today_date: None,
            current_today_order: None,
            local_date: "2026-08-25".into(),
            requested_today_order: Some(2),
        }
    }

    #[test]
    fn morning_can_commit_later_to_today() {
        let plan = transition_plan(input(
            TaskState::Later,
            TaskState::Today,
            DecisionPhase::Morning,
        ))
        .unwrap();
        assert_eq!(plan.today_date.as_deref(), Some("2026-08-25"));
        assert_eq!(plan.today_order, Some(2));
    }

    #[test]
    fn midday_override_requires_parking() {
        assert!(transition_plan(input(
            TaskState::Later,
            TaskState::Today,
            DecisionPhase::Midday
        ))
        .is_err());
        assert!(transition_plan(input(
            TaskState::Parking,
            TaskState::Today,
            DecisionPhase::Midday
        ))
        .is_ok());
    }

    #[test]
    fn evening_never_carries_a_task_to_today() {
        assert!(transition_plan(input(
            TaskState::Today,
            TaskState::Today,
            DecisionPhase::Evening
        ))
        .is_err());
    }

    #[test]
    fn recovery_always_precedes_morning() {
        let destination = daily_destination(FlowInput {
            onboarding_complete: true,
            tasks: vec![FlowTask {
                state: TaskState::Today,
                today_date: Some("2026-08-24".into()),
                created_local_date: "2026-08-24".into(),
            }],
            morning_completed: false,
            local_date: "2026-08-25".into(),
        });
        assert_eq!(destination, LaunchDestination::Recovery);
    }
}
