class TeamMemberService {
  constructor(db) {
    this.db = db;
  }

  listMembers() {
    return this.db
      .prepare(
        `SELECT id, name, role, phone, created_at, updated_at
         FROM team_members
         ORDER BY lower(name) ASC, id ASC`
      )
      .all();
  }

  upsertMember({ name, role, phone }) {
    const cleanedName = String(name || "").trim();
    const cleanedPhone = String(phone || "").trim();
    const cleanedRole = String(role || "").trim() || "Unassigned";

    if (!cleanedName) {
      throw new Error("Team member name is required.");
    }

    if (!cleanedPhone) {
      throw new Error("Phone number is required.");
    }

    this.db
      .prepare(
        `INSERT INTO team_members (name, role, phone, updated_at)
         VALUES (?, ?, ?, datetime('now'))
         ON CONFLICT(name) DO UPDATE SET
           role = excluded.role,
           phone = excluded.phone,
           updated_at = datetime('now')`
      )
      .run(cleanedName, cleanedRole, cleanedPhone);

    return this.db
      .prepare(
        `SELECT id, name, role, phone, created_at, updated_at
         FROM team_members
         WHERE lower(name) = lower(?)
         LIMIT 1`
      )
      .get(cleanedName);
  }

  deleteMember(memberId) {
    const id = Number(memberId);
    if (!Number.isInteger(id) || id <= 0) {
      throw new Error("Valid team member id is required.");
    }

    const result = this.db.prepare("DELETE FROM team_members WHERE id = ?").run(id);
    return { deleted: result.changes > 0, memberId: id };
  }

  listMemberEvents(memberId) {
    const id = Number(memberId);
    if (!Number.isInteger(id) || id <= 0) {
      throw new Error("Valid team member id is required.");
    }

    return this.db
      .prepare(
        `SELECT
           invoices.id AS invoice_id,
           invoices.invoice_number,
           invoices.type,
           invoices.client_name,
           invoices.event_date,
           invoices.event_venue,
           invoices.status,
           invoices.created_at,
           team_member_events.assigned_role
         FROM team_members
         JOIN team_member_events
           ON lower(team_member_events.member_name) = lower(team_members.name)
         JOIN invoices
           ON invoices.id = team_member_events.invoice_id
         WHERE team_members.id = ?
           AND invoices.is_deleted = 0
         ORDER BY
           CASE WHEN invoices.event_date IS NULL OR invoices.event_date = '' THEN 1 ELSE 0 END,
           invoices.event_date DESC,
           datetime(invoices.created_at) DESC`
      )
      .all(id);
  }
}

module.exports = { TeamMemberService };
