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
}

module.exports = { TeamMemberService };
