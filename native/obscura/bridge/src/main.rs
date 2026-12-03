use obscura_browser::{BrowserContext, Page};
use serde::Deserialize;
use serde_json::{json, Value};
use std::io::{self, BufRead, Write};
use std::sync::Arc;
use url::Url;

#[derive(Deserialize)]
#[serde(tag = "action", rename_all = "snake_case")]
enum Command {
    Open { url: String },
    Snapshot,
    Click { selector: String },
    Fill { selector: String, value: String },
    Select { selector: String, value: String },
}

struct Session {
    context: Arc<BrowserContext>,
    page: Option<Page>,
}

impl Session {
    async fn run(&mut self, command: Command) -> Result<Value, String> {
        if let Command::Open { ref url } = command {
            let parsed = Url::parse(url).map_err(|error| error.to_string())?;
            if !matches!(parsed.scheme(), "http" | "https")
                || !parsed.username().is_empty()
                || parsed.password().is_some()
            {
                return Err("Use an HTTP(S) URL without embedded credentials.".into());
            }
            let page = self
                .page
                .get_or_insert_with(|| Page::new("z1".into(), self.context.clone()));
            page.navigate(parsed.as_str())
                .await
                .map_err(|error| error.to_string())?;
            return Ok(page_info(page));
        }
        let page = self.page.as_mut().ok_or("Open a page first.")?;
        page.settle(250).await;
        page.process_pending_navigation()
            .await
            .map_err(|error| error.to_string())?;
        if matches!(command, Command::Snapshot) {
            let snapshot = page.evaluate_script(include_str!("snapshot.js"))?;
            return Ok(json!({ "page": page_info(page), "snapshot": snapshot }));
        }
        let args = match command {
            Command::Click { selector } => json!({ "action": "click", "selector": selector }),
            Command::Fill { selector, value } => {
                json!({ "action": "fill", "selector": selector, "value": value })
            }
            Command::Select { selector, value } => {
                json!({ "action": "select", "selector": selector, "value": value })
            }
            Command::Open { .. } | Command::Snapshot => unreachable!(),
        };
        let script = format!("({})({args})", include_str!("interact.js"));
        let result = page.evaluate_script(&script)?;
        if result != Value::Bool(true) {
            return Err(result
                .as_str()
                .unwrap_or("The element action failed.")
                .into());
        }
        page.settle(250).await;
        page.process_pending_navigation()
            .await
            .map_err(|error| error.to_string())?;
        Ok(page_info(page))
    }
}

fn page_info(page: &Page) -> Value {
    json!({
        "url": page.url_string(),
        "title": page.title.chars().take(300).collect::<String>(),
    })
}

#[tokio::main(flavor = "current_thread")]
async fn main() -> io::Result<()> {
    let mut session = Session {
        context: Arc::new(BrowserContext::new("z1".into())),
        page: None,
    };
    let stdin = io::stdin();
    let mut stdout = io::stdout().lock();
    for line in stdin.lock().lines() {
        let response = match serde_json::from_str(&line?) {
            Ok(command) => match session.run(command).await {
                Ok(result) => json!({ "result": result }),
                Err(error) => json!({ "error": error }),
            },
            Err(error) => json!({ "error": error.to_string() }),
        };
        serde_json::to_writer(&mut stdout, &response)?;
        writeln!(stdout)?;
        stdout.flush()?;
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test(flavor = "current_thread")]
    async fn snapshot_select_fill_and_click() {
        let context = Arc::new(BrowserContext::new("test".into()));
        let mut page = Page::new("fixture".into(), context.clone());
        page.navigate(concat!(
            "data:text/html,<label>Name<input id=name></label>",
            "<select id=city><option>Kyiv</option><option>Lutsk</option></select>",
            "<button onclick=\"document.getElementById('result').textContent=",
            "document.getElementById('name').value%2B' from '%2Bdocument.getElementById('city').value\">Send</button>",
            "<p id=result></p>",
        ))
        .await
        .unwrap();
        let mut session = Session {
            context,
            page: Some(page),
        };
        let initial = session.run(Command::Snapshot).await.unwrap();
        let controls = initial["snapshot"]["controls"].as_array().unwrap();
        assert_eq!(controls.len(), 3);
        session
            .run(Command::Fill {
                selector: controls[0]["selector"].as_str().unwrap().into(),
                value: "Test user".into(),
            })
            .await
            .unwrap();
        session
            .run(Command::Select {
                selector: controls[1]["selector"].as_str().unwrap().into(),
                value: "Lutsk".into(),
            })
            .await
            .unwrap();
        session
            .run(Command::Click {
                selector: controls[2]["selector"].as_str().unwrap().into(),
            })
            .await
            .unwrap();
        let result = session.run(Command::Snapshot).await.unwrap();
        assert!(result["snapshot"]["text"]
            .as_str()
            .unwrap()
            .contains("Test user from Lutsk"));
    }
}
