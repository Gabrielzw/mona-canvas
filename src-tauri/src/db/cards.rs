use super::Database;
use crate::config::{AppError, AppResult};
use rusqlite::params;
use serde::{Deserialize, Serialize};

#[derive(Clone, Serialize, Deserialize)]
pub struct Card {
    pub id: String,
    pub name: String,
    pub kind: String,
    pub description: String,
    pub outfit: String,
    pub images: [Option<String>; 3],
}

impl Database {
    pub fn cards(&self) -> AppResult<Vec<Card>> {
        let conn = self.conn.lock().unwrap();
        let mut stmt = conn.prepare("SELECT data FROM reference_cards ORDER BY rowid DESC")?;
        let mut cards = vec![];
        for row in stmt.query_map([], |r| r.get::<_, String>(0))? {
            cards.push(serde_json::from_str(&row?)?);
        }
        Ok(cards)
    }

    pub(crate) fn validate_card(card: &Card) -> AppResult<()> {
        if card.name.is_empty()
            || card.name.chars().count() > 40
            || !card
                .name
                .chars()
                .all(|c| c.is_alphanumeric() || c == '_' || c == '-')
            || ["Image", "Audio", "Video"].iter().any(|prefix| {
                card.name
                    .strip_prefix(prefix)
                    .is_some_and(|s| s.parse::<u32>().is_ok())
            })
        {
            return Err(AppError::InvalidConfig(
                "名称限 1–40 个文字、数字、下划线或短横线，不能使用媒体编号".into(),
            ));
        }
        if !matches!(card.kind.as_str(), "角色" | "场景" | "道具" | "画风")
            || card.description.len() + card.outfit.len() > 16384
            || (card.description.trim().is_empty()
                && card.outfit.trim().is_empty()
                && card.images.iter().all(Option::is_none))
        {
            return Err(AppError::InvalidConfig(
                "请添加参考图或填写设定，文字总长不超过 16 KB".into(),
            ));
        }
        Ok(())
    }

    pub fn save_card(&self, mut card: Card) -> AppResult<()> {
        card.name = card.name.trim().to_owned();
        Self::validate_card(&card)?;
        let conn = self.conn.lock().unwrap();
        for id in card.images.iter().flatten() {
            if !conn.query_row("SELECT EXISTS(SELECT 1 FROM assets WHERE id=?1 AND project_id IS NULL AND type='image')",[id],|r|r.get::<_,bool>(0))? {
                return Err(AppError::InvalidConfig("请选择全局图片素材".into()));
            }
        }
        if card.id.is_empty() {
            card.id = uuid::Uuid::new_v4().to_string();
        } else if !conn.query_row(
            "SELECT EXISTS(SELECT 1 FROM reference_cards WHERE id=?1 AND name=?2)",
            params![card.id, card.name],
            |r| r.get::<_, bool>(0),
        )? {
            return Err(AppError::InvalidConfig("卡片不存在或引用名已更改".into()));
        }
        if conn.query_row(
            "SELECT EXISTS(SELECT 1 FROM reference_cards WHERE name=?1 AND id<>?2)",
            params![card.name, card.id],
            |r| r.get::<_, bool>(0),
        )? {
            return Err(AppError::InvalidConfig("该引用名已存在".into()));
        }
        conn.execute("INSERT INTO reference_cards(id,name,data) VALUES(?1,?2,?3) ON CONFLICT(id) DO UPDATE SET data=excluded.data",
            params![card.id,card.name,serde_json::to_string(&card)?])?;
        Ok(())
    }
}
