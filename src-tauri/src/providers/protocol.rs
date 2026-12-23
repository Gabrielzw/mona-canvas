use crate::config::{AppError, AppResult};
use serde::{Deserialize, Serialize};
use serde_json::{Map, Value};
use std::collections::BTreeMap;

#[derive(Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ProtocolProfile {
    pub version: u8,
    pub name: String,
    pub operations: BTreeMap<String, Operation>,
}

#[derive(Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Operation {
    pub submit_path: String,
    #[serde(default = "post")]
    pub submit_method: String,
    pub body: Value,
    #[serde(default)]
    pub poll_path: Option<String>,
    #[serde(default = "get")]
    pub poll_method: String,
    pub task_id: String,
    #[serde(default)]
    pub status: Option<String>,
    #[serde(default)]
    pub result_url: Option<String>,
    #[serde(default)]
    pub result_base64: Option<String>,
    #[serde(default)]
    pub result_text: Option<String>,
}

fn post() -> String {
    "POST".into()
}
fn get() -> String {
    "GET".into()
}

impl ProtocolProfile {
    pub fn validate(&self) -> AppResult<()> {
        if self.version != 1
            || self.name.trim().is_empty()
            || self.name.len() > 100
            || self.operations.is_empty()
        {
            return Err(AppError::Ai("协议文件版本、名称或操作列表无效".into()));
        }
        for (kind, op) in &self.operations {
            if !matches!(kind.as_str(), "llm" | "image" | "video" | "audio")
                || !matches!(op.submit_method.as_str(), "POST")
                || !matches!(op.poll_method.as_str(), "GET")
                || !safe_path(&op.submit_path)
                || op
                    .poll_path
                    .as_deref()
                    .is_some_and(|p| !safe_path(p) || !p.contains("{{task_id}}"))
                || !op.task_id.starts_with('/')
                || [
                    &op.status,
                    &op.result_url,
                    &op.result_base64,
                    &op.result_text,
                ]
                .into_iter()
                .flatten()
                .any(|p| !p.starts_with('/'))
            {
                return Err(AppError::Ai(
                    "协议只允许相对路径、POST 提交、GET 轮询及 JSON Pointer 字段".into(),
                ));
            }
            validate_template(&op.body)?;
        }
        Ok(())
    }
}

fn safe_path(path: &str) -> bool {
    !path.trim().is_empty()
        && !path.contains("..")
        && path.len() <= 512
        && path
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || "/_-.{}:".contains(c))
}

fn validate_template(value: &Value) -> AppResult<()> {
    match value {
        Value::String(text) => {
            let mut rest: &str = text;
            while let Some(start) = rest.find("{{") {
                let tail = &rest[start + 2..];
                let end = tail
                    .find("}}")
                    .ok_or_else(|| AppError::Ai("协议模板变量未闭合".into()))?;
                let key = &tail[..end];
                if !matches!(
                    key,
                    "model"
                        | "prompt"
                        | "temperature"
                        | "size"
                        | "duration"
                        | "reference"
                        | "first"
                        | "last"
                        | "references"
                        | "media"
                        | "resolution"
                ) {
                    return Err(AppError::Ai(format!("协议模板变量不支持：{key}")));
                }
                rest = &tail[end + 2..];
            }
        }
        Value::Array(items) => {
            for item in items {
                validate_template(item)?;
            }
        }
        Value::Object(map) => {
            for item in map.values() {
                validate_template(item)?;
            }
        }
        _ => {}
    }
    Ok(())
}

pub fn render(value: &Value, vars: &Map<String, Value>) -> Value {
    match value {
        Value::String(text)
            if text.starts_with("{{")
                && text.ends_with("}}")
                && text.matches("{{").count() == 1 =>
        {
            vars.get(&text[2..text.len() - 2])
                .cloned()
                .unwrap_or(Value::Null)
        }
        Value::String(text) => {
            let mut output = text.clone();
            for (key, value) in vars {
                let token = format!("{{{{{key}}}}}");
                if output.contains(&token) {
                    let replacement = value
                        .as_str()
                        .map(str::to_owned)
                        .unwrap_or_else(|| value.to_string());
                    output = output.replace(&token, &replacement);
                }
            }
            Value::String(output)
        }
        Value::Array(items) => Value::Array(items.iter().map(|v| render(v, vars)).collect()),
        Value::Object(map) => Value::Object(
            map.iter()
                .map(|(k, v)| (k.clone(), render(v, vars)))
                .collect(),
        ),
        _ => value.clone(),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn validates_and_renders_only_the_documented_variables() {
        let profile: ProtocolProfile = serde_json::from_value(serde_json::json!({
            "version":1,"name":"Example","operations":{"video":{
                "submitPath":"videos","body":{"model":"{{model}}","input":{"prompt":"{{prompt}}","media":"{{media}}"},"parameters":{"resolution":"{{resolution}}"}},
                "taskId":"/task_id","pollPath":"videos/{{task_id}}","resultUrl":"/url"
            }}
        }))
        .unwrap();
        profile.validate().unwrap();
        let vars = Map::from_iter([
            ("model".into(), Value::String("m".into())),
            ("prompt".into(), Value::String("p".into())),
            (
                "media".into(),
                serde_json::json!([{"type":"first_frame","url":"https://example.test/first"}]),
            ),
            ("resolution".into(), Value::String("720p".into())),
        ]);
        assert_eq!(
            render(&profile.operations["video"].body, &vars),
            serde_json::json!({
                "model":"m",
                "input":{"prompt":"p","media":[{"type":"first_frame","url":"https://example.test/first"}]},
                "parameters":{"resolution":"720p"}
            })
        );
    }

    #[test]
    fn rejects_unknown_variables_and_absolute_paths() {
        let raw = serde_json::json!({"version":1,"name":"bad","operations":{"video":{
            "submitPath":"https://example.test","body":{"prompt":"{{api_key}}"},"taskId":"/id"
        }}});
        let profile: ProtocolProfile = serde_json::from_value(raw).unwrap();
        assert!(profile.validate().is_err());
    }
}
