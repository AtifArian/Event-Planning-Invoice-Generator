//! Checks what the screens send before it reaches the database.
//! Unknown keys are dropped; problems are reported by field path ("items.0.quantity").
use serde_json::{Map, Value};

pub enum Rule {
    Text { min: usize },
    Email,
    Money { positive: bool },
    Count,
    OneOf(&'static [&'static str]),
    List(&'static [Field]),
}

pub enum Need {
    Required,
    Optional,
    /// Used when the key is missing, as JSON.
    Default(&'static str),
}

pub struct Field(pub &'static str, pub Rule, pub Need);

use Need::{Default as Or, Optional, Required};
use Rule::{Count, Email, List, Money, OneOf, Text};

const SQUAD: &[Field] = &[
    Field("name", Text { min: 1 }, Required),
    Field("role", Text { min: 0 }, Optional),
    Field("phone", Text { min: 0 }, Optional),
];
const ITINERARY: &[Field] = &[
    Field("title", Text { min: 0 }, Optional),
    Field("venue", Text { min: 1 }, Required),
    Field("date", Text { min: 1 }, Required),
    Field("time", Text { min: 0 }, Optional),
];
const ITEMS: &[Field] = &[
    Field("description", Text { min: 1 }, Required),
    Field("quantity", Count, Required),
    Field("unitPrice", Money { positive: false }, Required),
];

pub const INVOICE_CREATE: &[Field] = &[
    Field("type", OneOf(&["birthday", "wedding"]), Or("\"birthday\"")),
    Field("clientName", Text { min: 1 }, Required),
    Field("clientPhone", Text { min: 0 }, Optional),
    Field("clientEmail", Email, Optional),
    Field("totalAmount", Money { positive: true }, Required),
    Field("advanceAmount", Money { positive: false }, Or("0")),
    Field("advanceAccountId", Text { min: 0 }, Optional),
    Field("eventDate", Text { min: 0 }, Optional),
    Field("eventVenue", Text { min: 0 }, Optional),
    Field("itinerary", List(ITINERARY), Or("[]")),
    Field("termsText", Text { min: 0 }, Optional),
    Field("notes", Text { min: 0 }, Optional),
    Field("squad", List(SQUAD), Or("[]")),
    Field("items", List(ITEMS), Or("[]")),
];

pub const INVOICE_UPDATE: &[Field] = &[
    Field("invoiceId", Text { min: 1 }, Required),
    Field("clientName", Text { min: 1 }, Optional),
    Field("clientPhone", Text { min: 0 }, Optional),
    Field("clientEmail", Email, Optional),
    Field("totalAmount", Money { positive: true }, Optional),
    Field("status", OneOf(&["pending", "completed"]), Optional),
    Field("advanceAmount", Money { positive: false }, Optional),
    Field("advanceAccountId", Text { min: 0 }, Optional),
    Field("eventDate", Text { min: 0 }, Optional),
    Field("eventVenue", Text { min: 0 }, Optional),
    Field("itinerary", List(ITINERARY), Optional),
    Field("termsText", Text { min: 0 }, Optional),
    Field("notes", Text { min: 0 }, Optional),
    Field("squad", List(SQUAD), Optional),
    Field("items", List(ITEMS), Optional),
];

pub const PAYMENT_ADD: &[Field] = &[
    Field("invoiceId", Text { min: 1 }, Required),
    Field("amount", Money { positive: true }, Required),
    Field("paidOn", Text { min: 0 }, Optional),
    Field("note", Text { min: 0 }, Optional),
    Field("accountId", Text { min: 0 }, Optional),
];

pub fn check(fields: &[Field], input: &Value) -> Result<Map<String, Value>, Vec<String>> {
    let mut problems = Vec::new();
    let clean = object(fields, input, "", &mut problems);
    if problems.is_empty() { Ok(clean) } else { Err(problems) }
}

/// Turns "invalid: items.0.quantity" into something a person can act on.
pub fn explain(error: &str) -> String {
    let Some(paths) = error.strip_prefix("invalid: ") else { return error.to_string() };
    let path = paths.split(", ").next().unwrap_or_default();
    let field = path.rsplit('.').next().unwrap_or_default();
    let row = path.split('.').nth(1).and_then(|i| i.parse::<usize>().ok()).map(|i| format!(" (row {})", i + 1));
    let message = match field {
        "clientName" => "Enter the client's name.",
        "clientEmail" => "That email address doesn't look right.",
        "totalAmount" => "The invoice total must be more than 0.",
        "advanceAmount" => "The advance can't be less than 0.",
        "amount" => "Enter a payment amount above 0.",
        "description" => "Every item needs a description.",
        "quantity" => "Quantity must be a whole number, 1 or more.",
        "unitPrice" => "The unit price can't be less than 0.",
        "venue" | "date" => "Each event needs both a venue and a date.",
        _ => return format!("Please check this field: {field}."),
    };
    format!("{message}{}", row.unwrap_or_default())
}

fn object(fields: &[Field], input: &Value, at: &str, problems: &mut Vec<String>) -> Map<String, Value> {
    let mut clean = Map::new();
    let Some(input) = input.as_object() else {
        problems.push(at.to_string());
        return clean;
    };
    for Field(key, rule, need) in fields {
        let path = if at.is_empty() { (*key).to_string() } else { format!("{at}.{key}") };
        match (input.get(*key), need) {
            (Some(value), _) => {
                if let Some(value) = apply(rule, value, &path, problems) {
                    clean.insert((*key).into(), value);
                }
            }
            (None, Required) => problems.push(path),
            (None, Optional) => {}
            (None, Or(json)) => {
                clean.insert((*key).into(), serde_json::from_str(json).unwrap_or_default());
            }
        }
    }
    clean
}

fn apply(rule: &Rule, value: &Value, path: &str, problems: &mut Vec<String>) -> Option<Value> {
    let ok = match rule {
        Text { min } => value.as_str().is_some_and(|s| s.len() >= *min),
        Email => value.as_str().is_some_and(|s| s.is_empty() || is_email(s)),
        Money { positive } => value.as_f64().is_some_and(|n| if *positive { n > 0.0 } else { n >= 0.0 }),
        Count => value.as_f64().is_some_and(|n| n >= 1.0 && n.fract() == 0.0),
        OneOf(options) => value.as_str().is_some_and(|s| options.contains(&s)),
        List(fields) => {
            let Some(list) = value.as_array() else {
                problems.push(path.to_string());
                return None;
            };
            let items = list.iter().enumerate();
            return Some(
                items.map(|(i, v)| Value::Object(object(fields, v, &format!("{path}.{i}"), problems))).collect(),
            );
        }
    };
    if !ok {
        problems.push(path.to_string());
    }
    ok.then(|| value.clone())
}

/// Same rule the original used (zod 3): a dotted domain, no leading, trailing or double dots.
fn is_email(text: &str) -> bool {
    let Some((local, domain)) = text.split_once('@') else { return false };
    let local_ok = !local.is_empty()
        && !local.starts_with('.')
        && !local.ends_with(['.', '\''])
        && local.bytes().all(|b| b.is_ascii_alphanumeric() || b"_'+-.".contains(&b));
    let labels: Vec<&str> = domain.split('.').collect();
    let label_ok = |l: &&str| {
        l.bytes().next().is_some_and(|b| b.is_ascii_alphanumeric())
            && l.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'-')
    };
    let tld_ok = labels.last().is_some_and(|l| l.len() >= 2 && l.bytes().all(|b| b.is_ascii_alphabetic()));
    local_ok && !text.contains("..") && labels.len() >= 2 && labels.iter().all(label_ok) && tld_ok
}
