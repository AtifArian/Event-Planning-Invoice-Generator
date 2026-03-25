const { v4: uuidv4 } = require("uuid");

class TemplateService {
  constructor(db) {
    this.db = db;
  }

  createTemplate({ templateType, name, content }) {
    const id = uuidv4();
    this.db
      .prepare(
        "INSERT INTO templates (id, template_type, name, content_json, updated_at) VALUES (?, ?, ?, ?, datetime('now'))"
      )
      .run(id, templateType, name, JSON.stringify(content || {}));

    return this.getTemplate(id);
  }

  updateTemplate({ templateId, name, content }) {
    const current = this.getTemplate(templateId);
    if (!current) {
      throw new Error("Template not found");
    }

    this.db
      .prepare(
        "UPDATE templates SET name = ?, content_json = ?, updated_at = datetime('now') WHERE id = ?"
      )
      .run(name ?? current.name, JSON.stringify(content ?? current.content), templateId);

    return this.getTemplate(templateId);
  }

  deleteTemplate(templateId) {
    this.db.prepare("DELETE FROM templates WHERE id = ?").run(templateId);
    return { templateId, deleted: true };
  }

  getTemplate(templateId) {
    const row = this.db.prepare("SELECT * FROM templates WHERE id = ?").get(templateId);
    if (!row) {
      return null;
    }

    return {
      ...row,
      content: JSON.parse(row.content_json)
    };
  }

  listTemplates(templateType) {
    const rows = templateType
      ? this.db
          .prepare("SELECT * FROM templates WHERE template_type = ? ORDER BY datetime(updated_at) DESC")
          .all(templateType)
      : this.db.prepare("SELECT * FROM templates ORDER BY datetime(updated_at) DESC").all();

    return rows.map((row) => ({
      ...row,
      content: JSON.parse(row.content_json)
    }));
  }
}

module.exports = { TemplateService };
