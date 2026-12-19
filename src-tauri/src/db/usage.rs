use crate::{config::AppResult, db::Database, providers::settings::Settings, AppState};
use rusqlite::params;
use serde::Serialize;
use tauri::State;

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Usage {
    date: String,
    project_id: String,
    project: String,
    site: String,
    model: String,
    currency: String,
    count: i64,
    actual: Option<f64>,
    estimate: Option<f64>,
    unknown: i64,
}
impl Database {
    pub fn record_usage(
        &self,
        id: &str,
        project: &str,
        settings: &Settings,
        model: &str,
        charge: Option<(f64, String)>,
    ) -> AppResult<()> {
        let estimate = settings.rules.get(model).and_then(|rule| rule.price);
        let (actual, currency) = match charge {
            Some((n, c)) => (Some(n), c),
            None => (None, settings.currency.clone()),
        };
        self.conn.lock().unwrap().execute("INSERT INTO usage_log(id,project_id,project_name,site,model,currency,actual,estimate,created_at)
          SELECT ?1,id,name,?3,?4,?5,?6,?7,?8 FROM projects WHERE id=?2
          ON CONFLICT(id) DO UPDATE SET actual=excluded.actual,currency=excluded.currency WHERE excluded.actual IS NOT NULL",
          params![id,project,settings.name,model,currency,actual,estimate,chrono::Utc::now().to_rfc3339()])?;
        Ok(())
    }
    pub fn usage(&self) -> AppResult<Vec<Usage>> {
        let conn = self.conn.lock().unwrap();
        let mut stmt=conn.prepare("SELECT date(u.created_at,'localtime'),project_id,COALESCE(p.name,project_name),site,model,currency,
            COUNT(*), SUM(actual), SUM(CASE WHEN actual IS NULL THEN estimate END), SUM(actual IS NULL AND estimate IS NULL)
            FROM usage_log u LEFT JOIN projects p ON p.id=u.project_id GROUP BY 1,2,3,4,5,6 ORDER BY 1 DESC,3,4,5")?;
        let rows = stmt
            .query_map([], |r| {
                Ok(Usage {
                    date: r.get(0)?,
                    project_id: r.get(1)?,
                    project: r.get(2)?,
                    site: r.get(3)?,
                    model: r.get(4)?,
                    currency: r.get(5)?,
                    count: r.get(6)?,
                    actual: r.get(7)?,
                    estimate: r.get(8)?,
                    unknown: r.get(9)?,
                })
            })?
            .collect::<Result<Vec<_>, _>>()?;
        Ok(rows)
    }
}
#[tauri::command]
pub fn usage_report(state: State<'_, AppState>) -> AppResult<Vec<Usage>> {
    state.db.usage()
}
