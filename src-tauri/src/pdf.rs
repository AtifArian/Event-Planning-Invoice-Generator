//! The client's invoice: an HTML page, printed to PDF by the hidden WebView.
use base64::{Engine as _, engine::general_purpose::STANDARD as BASE64};
use chrono::{DateTime, Local, NaiveDate, NaiveDateTime};
use serde_json::{Value, json};
use std::fmt::Write;
use tauri::{AppHandle, Manager, WebviewUrl, WebviewWindow, WebviewWindowBuilder, webview::PageLoadEvent};

use crate::db::{Result, text};

const PAGE: &str = "https://www.facebook.com/ChitraDarpanBD";

fn safe(value: &str) -> String {
    let mut out = String::with_capacity(value.len());
    for c in value.chars() {
        match c {
            '&' => out.push_str("&amp;"),
            '<' => out.push_str("&lt;"),
            '>' => out.push_str("&gt;"),
            '"' => out.push_str("&quot;"),
            '\'' => out.push_str("&#39;"),
            c => out.push(c),
        }
    }
    out
}

/// Escaped text of a field, or "-" when it is empty.
fn field(value: &Value, key: &str) -> String {
    safe(value[key].as_str().filter(|t| !t.is_empty()).unwrap_or("-"))
}

/// Indian digit grouping, with paisa only when there are any: 12,34,567.50
fn money(amount: f64) -> String {
    let paisa = (amount.abs() * 100.0).round();
    let (whole, rest) = (format!("{:.0}", (paisa / 100.0).floor()), paisa % 100.0);
    let mut grouped = String::new();
    for (i, digit) in whole.chars().enumerate() {
        let left = whole.len() - i;
        if i > 0 && (left == 3 || (left > 3 && left % 2 == 1)) {
            grouped.push(',');
        }
        grouped.push(digit);
    }
    let sign = if amount < 0.0 && paisa > 0.0 { "-" } else { "" };
    if rest > 0.0 { format!("{sign}{grouped}.{rest:02.0}") } else { format!("{sign}{grouped}") }
}

fn event_date(value: &str) -> String {
    match NaiveDate::parse_from_str(value, "%Y-%m-%d") {
        Ok(date) => date.format("%b %-d, %Y").to_string(),
        Err(_) if value.is_empty() => "-".into(),
        Err(_) => safe(value),
    }
}

/// Stored times are UTC; the invoice shows the local day.
fn issued(value: &str) -> String {
    let utc = NaiveDateTime::parse_from_str(value, "%Y-%m-%d %H:%M:%S").map(|t| t.and_utc());
    match utc.or_else(|_| DateTime::parse_from_rfc3339(value).map(|t| t.to_utc())) {
        Ok(time) => time.with_timezone(&Local).format("%B %-d, %Y").to_string(),
        Err(_) => safe(value),
    }
}

fn clock(value: &str) -> String {
    let parts =
        value.split_once(':').and_then(|(h, m)| Some((h.parse::<u32>().ok()?, m.get(..2)?.parse::<u32>().ok()?)));
    match parts {
        Some((h, m)) => {
            let hour = if h % 12 == 0 { 12 } else { h % 12 };
            format!("{hour}:{m:02} {}", if h % 24 >= 12 { "PM" } else { "AM" })
        }
        None if value.is_empty() => "-".into(),
        None => safe(value),
    }
}

pub fn html(invoice: &Value) -> String {
    let list = |key: &str| invoice[key].as_array().cloned().unwrap_or_default();
    let number = |key: &str| invoice[key].as_f64().unwrap_or_default();
    let row = |label: &str, class: &str, amount: String| {
        format!(r#"<div class="summary-row{class}"><span>{label}</span><b>{amount}</b></div>"#)
    };

    let mut itinerary = list("itinerary");
    if itinerary.is_empty() {
        itinerary
            .push(json!({ "title": "", "venue": invoice["event_venue"], "date": invoice["event_date"], "time": "" }));
    }
    let has_event =
        |e: &Value| ["title", "venue", "date"].iter().any(|k| e[*k].as_str().is_some_and(|t| !t.is_empty()));
    let mut events = String::new();
    for e in &itinerary {
        let title = e["title"].as_str().filter(|t| !t.is_empty()).unwrap_or(if has_event(e) { "Event" } else { "-" });
        let _ = write!(
            events,
            r#"<div class="itinerary-row"><div><p class="itinerary-title">{}</p><p class="itinerary-venue">{}</p></div>
               <p class="itinerary-datetime">{}<br><span>{}</span></p></div>"#,
            safe(title),
            field(e, "venue"),
            event_date(e["date"].as_str().unwrap_or_default()),
            clock(e["time"].as_str().unwrap_or_default()),
        );
    }

    let items = list("items");
    let mut services = String::new();
    let mut subtotal = 0.0;
    for item in &items {
        let amount = item["line_total"].as_f64().unwrap_or_default();
        subtotal += amount;
        let name = field(item, "description");
        let _ = write!(
            services,
            r#"<div class="service-row"><div class="service-name">{name}</div><div class="service-details">{name}</div>
               <div class="service-amount">৳ {}</div></div>"#,
            money(amount),
        );
    }
    if items.is_empty() {
        services = r#"<div class="service-row"><div class="service-name">-</div><div class="service-details">-</div>
                      <div class="service-amount">৳ 0</div></div>"#
            .into();
    }

    let paid: f64 = list("payments").iter().filter_map(|p| p["amount"].as_f64()).sum();
    let mut summary =
        row("Subtotal", "", format!("৳ {}", money(if subtotal > 0.0 { subtotal } else { number("total_amount") })));
    let advance = format!("-৳ {}", money(number("advance_amount")));
    if paid > 0.0 {
        summary += &row("Booking Advance", "", advance);
        summary += &row("Payments Received", " advance", format!("-৳ {}", money(paid)));
    } else {
        summary += &row("Booking Advance", " advance", advance);
    }

    let terms: String = invoice["terms_text"]
        .as_str()
        .unwrap_or_default()
        .lines()
        .map(str::trim)
        .filter(|l| !l.is_empty())
        .map(|l| format!("<li>{}</li>", safe(l)))
        .collect();

    let accounts = list("pay_to");
    let mut pay_to = String::new();
    if !accounts.is_empty() && number("due_amount") > 0.0 {
        let lines: String =
            accounts.iter().map(|a| format!("<p><b>{}</b> {}</p>", field(a, "name"), field(a, "details"))).collect();
        pay_to = format!(r#"<div class="pay-to"><h4>How to pay</h4>{lines}</div>"#);
    }

    let client: String = invoice["client_name"]
        .as_str()
        .unwrap_or("-")
        .split(" & ")
        .filter(|name| !name.trim().is_empty())
        .enumerate()
        .map(|(i, name)| {
            format!(r#"<p class="invoice-to-name">{}{}</p>"#, if i > 0 { "&amp; " } else { "" }, safe(name))
        })
        .collect();

    format!(
        r#"<head><meta charset="UTF-8"><title>{invoice_number}</title><style>{css}</style></head>
<body><main>
  <header class="header">
    <div>
      <h1 class="brand">চিত্রদর্পন - ChitraDarpan</h1>
      <p class="brand-sub">Mirror of Memories</p>
      <div class="doc-card">
        <p class="doc-label">Document Identification</p>
        <h2 class="doc-id">{invoice_number}</h2>
        <p class="doc-date">Issued: {issued}</p>
      </div>
    </div>
    <div class="qr-wrap">
      <a href="{PAGE}"><img alt="QR Code" src="data:image/png;base64,{qr}"></a>
      <p class="qr-caption">Facebook Page</p>
    </div>
  </header>
  <section class="editorial-grid">
    <div class="card">
      <h3 class="section-label">Invoice To</h3>
      {client}
      <div class="invoice-contact"><p style="margin:0;">{phone}</p><p style="margin:0;">{email}</p></div>
    </div>
    <div class="card"><h3 class="itinerary-header">Event Itinerary &amp; Venues</h3>{events}</div>
  </section>
  <section class="services">
    <div class="service-head"><div>Service / Package</div><div>Details</div><div style="text-align:right;">Amount</div></div>
    {services}
  </section>
  <section class="finance">
    <div class="terms"><h4>Terms &amp; Conditions</h4><ul>{terms}</ul>{pay_to}</div>
    <div class="summary">
      {summary}
      <div class="remaining">
        <p class="remaining-label">Remaining Balance</p>
        <p class="remaining-value">৳ {due}</p>
        <div class="remaining-glow"></div>
      </div>
    </div>
  </section>
  <footer class="footer">
    <div><p class="footer-thanks">Thank you for letting us capture your story.</p></div>
    <div><p class="signature-label">Authorized Signature</p><div class="signature-line"></div><p class="signature-role">Management</p></div>
  </footer>
</main></body>"#,
        css = include_str!("../assets/invoice.css"),
        qr = BASE64.encode(include_bytes!("../assets/qrcode.png")),
        invoice_number = field(invoice, "invoice_number"),
        issued = issued(invoice["created_at"].as_str().unwrap_or_default()),
        phone = field(invoice, "client_phone"),
        email = field(invoice, "client_email"),
        due = money(number("due_amount")),
    )
}

/// One print at a time: they share the hidden window.
#[derive(Default)]
pub struct Printer(tauri::async_runtime::Mutex<()>);

pub async fn render(app: &AppHandle, invoice: &Value) -> Result<Vec<u8>> {
    let printer = app.state::<Printer>();
    let _turn = printer.0.lock().await;
    let window = match app.get_webview_window("pdf") {
        Some(window) => window,
        None => open_hidden(app).await?,
    };
    let script = format!(
        "document.documentElement.innerHTML = {}; Promise.all([document.fonts.ready, ...[...document.images].map(i => i.decode())]).then(() => 1)",
        Value::from(html(invoice))
    );
    let shown = devtools(&window, "Runtime.evaluate", json!({ "expression": script, "awaitPromise": true })).await?;
    if !shown["exceptionDetails"].is_null() {
        return Err(format!("Could not lay out the invoice: {}", shown["exceptionDetails"]["text"]));
    }
    let printed =
        devtools(&window, "Page.printToPDF", json!({ "printBackground": true, "preferCSSPageSize": true })).await?;
    BASE64.decode(printed["data"].as_str().ok_or("The PDF came back empty.")?).map_err(text)
}

async fn open_hidden(app: &AppHandle) -> Result<WebviewWindow> {
    let (ready, mut wait) = tauri::async_runtime::channel(1);
    let window = WebviewWindowBuilder::new(app, "pdf", WebviewUrl::App("print.html".into()))
        .visible(false)
        .skip_taskbar(true)
        .on_page_load(move |_, page| {
            if page.event() == PageLoadEvent::Finished {
                let _ = ready.try_send(());
            }
        })
        .build()
        .map_err(text)?;
    wait.recv().await.ok_or("The PDF window did not open.")?;
    Ok(window)
}

/// Calls the WebView's built-in DevTools, the same printing Electron used.
#[expect(unsafe_code, reason = "WebView2 is only reachable through COM")]
async fn devtools(window: &WebviewWindow, method: &'static str, params: Value) -> Result<Value> {
    use webview2_com::CallDevToolsProtocolMethodCompletedHandler;
    use windows_core::HSTRING;

    let (done, mut wait) = tauri::async_runtime::channel(1);
    window
        .with_webview(move |webview| {
            let failed = done.clone();
            let handler = CallDevToolsProtocolMethodCompletedHandler::create(Box::new(move |status, answer| {
                let _ = done.try_send(status.map(|()| answer).map_err(text));
                Ok(())
            }));
            // SAFETY: Tauri runs this on the UI thread that owns the WebView, as COM requires, and
            // both strings live until the call returns.
            let started = unsafe {
                webview.controller().CoreWebView2().and_then(|core| {
                    core.CallDevToolsProtocolMethod(
                        &HSTRING::from(method),
                        &HSTRING::from(params.to_string()),
                        &handler,
                    )
                })
            };
            if let Err(error) = started {
                let _ = failed.try_send(Err(text(error)));
            }
        })
        .map_err(text)?;
    let answer = wait.recv().await.ok_or("The PDF window closed.")??;
    serde_json::from_str(&answer).map_err(text)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn formats_match_the_original() {
        let amounts =
            [(0.0, "0"), (999.0, "999"), (1000.0, "1,000"), (123456.0, "1,23,456"), (12345678.5, "1,23,45,678.50")];
        for (amount, shown) in amounts {
            assert_eq!(money(amount), shown);
        }
        assert_eq!(event_date("2027-02-01"), "Feb 1, 2027");
        assert_eq!(
            (clock("00:05").as_str(), clock("12:30").as_str(), clock("18:30").as_str()),
            ("12:05 AM", "12:30 PM", "6:30 PM")
        );
    }

    #[test]
    fn client_text_is_escaped_and_totals_add_up() {
        let page = html(&json!({
            "invoice_number": "WED-1", "client_name": "<b>N</b> & Rafi", "created_at": "2026-12-01 10:00:00", "total_amount": 1000,
            "advance_amount": 200, "due_amount": 500, "items": [{ "description": "<script>x</script>", "line_total": 1000 }],
            "payments": [{ "amount": 300 }], "itinerary": [], "terms_text": "A\n\n B "
        }));
        assert!(
            !page.contains("<script>x") && page.contains("&lt;b&gt;N&lt;/b&gt;</p>") && page.contains("&amp; Rafi")
        );
        assert!(page.contains("Payments Received</span><b>-৳ 300") && page.contains("<li>A</li><li>B</li>"));
    }
}
