mod domain;
mod persistence;

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .plugin(
            tauri_plugin_sql::Builder::default()
                .add_migrations(
                    "sqlite:scrub.db",
                    vec![
                        tauri_plugin_sql::Migration {
                            version: 1,
                            description: "initial_schema",
                            sql: include_str!("../migrations/0001_initial.sql"),
                            kind: tauri_plugin_sql::MigrationKind::Up,
                        },
                        tauri_plugin_sql::Migration {
                            version: 2,
                            description: "decision_integrity",
                            sql: include_str!("../migrations/0002_decision_integrity.sql"),
                            kind: tauri_plugin_sql::MigrationKind::Up,
                        },
                    ],
                )
                .build(),
        )
        .plugin(tauri_plugin_global_shortcut::Builder::new().build())
        .invoke_handler(tauri::generate_handler![
            domain::plan_task_transition,
            domain::resolve_daily_destination,
            persistence::transition_task_atomic,
            persistence::undo_decision_atomic,
            persistence::touch_trickle_atomic,
            persistence::complete_onboarding_atomic
        ])
        .run(tauri::generate_context!())
        .expect("error while running Scrub");
}

#[cfg(test)]
mod bundle_tests {
    #[test]
    fn macos_bundle_declares_the_generated_icon() {
        let config: serde_json::Value =
            serde_json::from_str(include_str!("../tauri.conf.json")).unwrap();
        let icons = config["bundle"]["icon"].as_array().unwrap();

        assert!(icons.iter().any(|icon| icon == "icons/icon.icns"));
        assert!(std::path::Path::new(env!("CARGO_MANIFEST_DIR"))
            .join("icons/icon.icns")
            .is_file());
    }
}
