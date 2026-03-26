(function () {
  const VIEW_TITLES = {
    history: "Invoice History",
    wedding: "Wedding Invoice",
    birthday: "Birthday Invoice",
    settings: "Settings",
    teamMembers: "Team Members",
    pdfPreview: "Invoice PDF Preview"
  };

  let activeView = "history";
  let previewInvoice = null;
  let teamMembers = [];
  let googleBackups = [];
  let driveAuthenticatedThisSession = false;
  const DEFAULT_TERMS_TEXT = [
    "Final media delivery may take up to 45 business days from the final event date.",
    "For every extra hour of coverage beyond the agreed schedule, a fee of ৳ 2,000 will be charged.",
    "Booking advance is non-refundable and required to secure your event dates."
  ].join("\n");

  const formState = {
    wedding: { invoiceId: null, squad: [], termsText: DEFAULT_TERMS_TEXT },
    birthday: { invoiceId: null, squad: [], termsText: DEFAULT_TERMS_TEXT }
  };

  const pages = Array.from(document.querySelectorAll(".page"));
  const navButtons = Array.from(document.querySelectorAll(".nav-btn[data-view]"));
  const titleEl = document.getElementById("active-title");

  function money(value) {
    return Number(value || 0).toFixed(2);
  }

  function backupScheduleLabel(cronExpr) {
    const map = {
      "0 */6 * * *": "Every 6 hours",
      "0 */12 * * *": "Every 12 hours",
      "0 2 * * *": "Daily at 2:00 AM",
      "0 23 * * *": "Daily at 11:00 PM"
    };

    return map[String(cronExpr || "")] || String(cronExpr || "Custom");
  }

  function supportsTeamMemberApi() {
    return Boolean(
      window.appApi?.teamMembers &&
        typeof window.appApi.teamMembers.list === "function" &&
        typeof window.appApi.teamMembers.upsert === "function" &&
        typeof window.appApi.teamMembers.delete === "function"
    );
  }

  async function loadTeamMembers() {
    if (!supportsTeamMemberApi()) {
      try {
        const raw = localStorage.getItem("team.members.fallback");
        const parsed = raw ? JSON.parse(raw) : [];
        teamMembers = Array.isArray(parsed)
          ? parsed
              .filter((member) => member && member.name)
              .map((member, index) => ({
                id: Number(member.id) || index + 1,
                name: String(member.name || "").trim(),
                role: String(member.role || "").trim() || "Unassigned",
                phone: String(member.phone || "").trim()
              }))
          : [];
      } catch (_error) {
        teamMembers = [];
      }
      return;
    }

    const response = await window.appApi.teamMembers.list();
    if (!response.ok) {
      throw new Error(response.error || "Failed to load team members.");
    }

    teamMembers = Array.isArray(response.data)
      ? response.data
          .filter((member) => member && member.name)
          .map((member) => ({
            id: member.id,
            name: String(member.name || "").trim(),
            role: String(member.role || "").trim() || "Unassigned",
            phone: String(member.phone || "").trim()
          }))
      : [];
  }

  function saveTeamMembersFallback() {
    localStorage.setItem("team.members.fallback", JSON.stringify(teamMembers));
  }

  function applyTheme(theme) {
    const root = document.documentElement;
    const next = theme === "light" ? "light" : "dark";
    root.classList.remove("light", "dark");
    root.classList.add(next);
    localStorage.setItem("ui.theme", next);

    const toggleButton = document.getElementById("theme-toggle");
    if (toggleButton) {
      toggleButton.textContent = next === "dark" ? "Switch to Light" : "Switch to Dark";
    }
  }

  function bindThemeToggle() {
    const savedTheme = localStorage.getItem("ui.theme");
    applyTheme(savedTheme || "dark");

    document.getElementById("theme-toggle")?.addEventListener("click", () => {
      const isDark = document.documentElement.classList.contains("dark");
      applyTheme(isDark ? "light" : "dark");
    });
  }

  function getDefaultTermsText() {
    return localStorage.getItem("pdf.defaultTerms") || DEFAULT_TERMS_TEXT;
  }

  function loadDefaultTermsUI() {
    const termsEl = document.getElementById("pdf-default-terms");
    if (termsEl) {
      termsEl.value = getDefaultTermsText();
    }
  }

  function bindPdfDefaultTermsActions() {
    const saveButton = document.getElementById("pdf-terms-save");
    const termsEl = document.getElementById("pdf-default-terms");
    const statusEl = document.getElementById("pdf-terms-status");

    saveButton?.addEventListener("click", () => {
      const value = String(termsEl?.value || "").trim();
      const nextTerms = value || DEFAULT_TERMS_TEXT;
      localStorage.setItem("pdf.defaultTerms", nextTerms);
      if (termsEl) {
        termsEl.value = nextTerms;
      }
      if (statusEl) {
        statusEl.textContent = "PDF default terms saved.";
      }
    });
  }

  function openDriveDialog({ title = "Notification", message = "", confirm = false, okText = "OK", cancelText = "Cancel" }) {
    const popupBackdrop = document.getElementById("app-popup-backdrop");
    const popupTitle = document.getElementById("app-popup-title");
    const popupMessage = document.getElementById("app-popup-message");
    const popupClose = document.getElementById("app-popup-close");
    const popupCancel = document.getElementById("app-popup-cancel");

    if (!popupBackdrop || !popupTitle || !popupMessage || !popupClose || !popupCancel) {
      if (confirm) {
        return Promise.resolve(window.confirm(String(message || "Are you sure?")));
      }
      window.alert(String(message || "Done."));
      return Promise.resolve(true);
    }

    return new Promise((resolve) => {
      popupTitle.textContent = String(title || "Notification");
      popupMessage.textContent = String(message || "");
      popupClose.textContent = String(okText || "OK");
      popupCancel.textContent = String(cancelText || "Cancel");
      popupCancel.classList.toggle("hidden", !confirm);
      popupBackdrop.classList.remove("hidden");

      const cleanup = () => {
        popupBackdrop.classList.add("hidden");
        popupClose.removeEventListener("click", onConfirm);
        popupCancel.removeEventListener("click", onCancel);
        popupBackdrop.removeEventListener("click", onBackdropClick);
      };

      const onConfirm = () => {
        cleanup();
        resolve(true);
      };

      const onCancel = () => {
        cleanup();
        resolve(false);
      };

      const onBackdropClick = (event) => {
        if (event.target === popupBackdrop) {
          onCancel();
        }
      };

      popupClose.addEventListener("click", onConfirm);
      popupCancel.addEventListener("click", onCancel);
      popupBackdrop.addEventListener("click", onBackdropClick);
    });
  }

  function showDrivePopup(message) {
    return openDriveDialog({
      title: "Notification",
      message,
      confirm: false,
      okText: "OK"
    });
  }

  function showDriveConfirm(message, options = {}) {
    return openDriveDialog({
      title: options.title || "Please Confirm",
      message,
      confirm: true,
      okText: options.okText || "Continue",
      cancelText: options.cancelText || "Cancel"
    });
  }

  async function refreshGoogleDriveStatus() {
    const statusEl = document.getElementById("gdrive-status");
    const connectButton = document.getElementById("gdrive-connect");
    if (!statusEl) {
      return;
    }

    const response = await window.appApi.integration.backupStatus();
    if (!response.ok) {
      if (connectButton) {
        connectButton.textContent = "Login with Google";
        connectButton.dataset.authState = "logged-out";
      }
      driveAuthenticatedThisSession = false;
      statusEl.textContent = "";
      return;
    }

    if (connectButton) {
      const isAuthenticated = Boolean(response.data?.authenticated) && driveAuthenticatedThisSession;
      connectButton.textContent = isAuthenticated ? "LogOut" : "Login with Google";
      connectButton.dataset.authState = isAuthenticated ? "logged-in" : "logged-out";
    }

    statusEl.textContent = "";
  }

  function ensureScheduleOption(selectEl, cronExpr) {
    if (!selectEl || !cronExpr) {
      return;
    }

    const exists = Array.from(selectEl.options).some((option) => option.value === cronExpr);
    if (exists) {
      return;
    }

    const option = document.createElement("option");
    option.value = cronExpr;
    option.textContent = `Custom (${cronExpr})`;
    selectEl.appendChild(option);
  }

  async function refreshAutoBackupControls() {
    const toggle = document.getElementById("gdrive-auto-backup-toggle");
    const schedule = document.getElementById("gdrive-auto-backup-cron");
    if (!toggle || !schedule) {
      return;
    }

    const response = await window.appApi.integration.backupScheduleGet();
    if (!response.ok) {
      await refreshGoogleDriveStatus();
      return;
    }

    const enabled = response.data?.enabled !== false;
    const cronExpr = String(response.data?.cronExpr || "0 */6 * * *");

    toggle.checked = enabled;
    ensureScheduleOption(schedule, cronExpr);
    schedule.value = cronExpr;
  }

  function formatBackupSize(bytes) {
    const size = Number(bytes || 0);
    if (!size) {
      return "0 B";
    }

    if (size < 1024) {
      return `${size} B`;
    }

    if (size < 1024 * 1024) {
      return `${(size / 1024).toFixed(1)} KB`;
    }

    return `${(size / (1024 * 1024)).toFixed(2)} MB`;
  }

  function formatBackupDate(value) {
    const date = new Date(value || "");
    if (Number.isNaN(date.getTime())) {
      return "Unknown date";
    }

    return date.toLocaleString("en-US", {
      year: "numeric",
      month: "short",
      day: "numeric",
      hour: "2-digit",
      minute: "2-digit"
    });
  }

  async function refreshBackupPicker(messageWhenLoaded) {
    const response = await window.appApi.integration.backupList();
    if (!response.ok) {
      googleBackups = [];
      await refreshGoogleDriveStatus();
      return;
    }

    googleBackups = Array.isArray(response.data) ? response.data : [];
    if (messageWhenLoaded) {
      showDrivePopup(messageWhenLoaded);
    }
  }

  function bindGoogleDriveSettingsActions() {
    document.getElementById("gdrive-connect")?.addEventListener("click", async () => {
      const connectButton = document.getElementById("gdrive-connect");
      const isLoggedIn = connectButton?.dataset.authState === "logged-in";

      if (isLoggedIn) {
        const response = await window.appApi.integration.backupAuthLogout();
        if (!response.ok) {
          showDrivePopup(`Logout failed: ${response.error}`);
          await refreshGoogleDriveStatus();
          return;
        }

        driveAuthenticatedThisSession = false;
        googleBackups = [];
        showDrivePopup("Logged out.");
        await refreshGoogleDriveStatus();
        return;
      }

      const response = await window.appApi.integration.backupAuthStart();
      if (!response.ok) {
        showDrivePopup(`Login failed: ${response.error}`);
        await refreshGoogleDriveStatus();
        return;
      }

      driveAuthenticatedThisSession = true;
      showDrivePopup("Successful Logged in.");
      await refreshGoogleDriveStatus();
      await refreshBackupPicker();
    });

    document.getElementById("gdrive-backup-now")?.addEventListener("click", async () => {
      const response = await window.appApi.integration.backupNow();
      if (!response.ok) {
        showDrivePopup(`Backup failed: ${response.error}`);
        await refreshGoogleDriveStatus();
        return;
      }

      showDrivePopup("Backup saved.");
      await refreshGoogleDriveStatus();
      await refreshBackupPicker();
    });

    document.getElementById("gdrive-save-auto-settings")?.addEventListener("click", async () => {
      const toggle = document.getElementById("gdrive-auto-backup-toggle");
      const schedule = document.getElementById("gdrive-auto-backup-cron");
      const enabled = Boolean(toggle?.checked);
      const cronExpr = String(schedule?.value || "0 */6 * * *").trim();

      const response = await window.appApi.integration.backupScheduleSet({ enabled, cronExpr });
      if (!response.ok) {
        showDrivePopup(`Auto backup update failed: ${response.error}`);
        await refreshGoogleDriveStatus();
        return;
      }

      showDrivePopup("Auto backup settings saved.");
      await refreshGoogleDriveStatus();
      await refreshAutoBackupControls();
    });

    document.getElementById("gdrive-restore")?.addEventListener("click", async () => {
      try {
        const listResponse = await window.appApi.integration.backupList();
        if (!listResponse?.ok) {
          showDrivePopup(listResponse?.error || "Unable to load backups from Google Drive.");
          await refreshGoogleDriveStatus();
          return;
        }

        const backups = Array.isArray(listResponse.data) ? listResponse.data : [];
        googleBackups = backups;
        if (!backups.length) {
          showDrivePopup("No backups found on Google Drive.");
          await refreshGoogleDriveStatus();
          return;
        }

        const backupCurrentState = await showDriveConfirm(
          "Warning: restore can overwrite current data.\n\nRecommended: backup current state first.\n\nDo you want to create a safety backup now?",
          { title: "Restore Warning", okText: "Backup First", cancelText: "Skip Backup" }
        );

        if (backupCurrentState) {
          const safetyBackupResponse = await window.appApi.integration.backupNow();
          if (!safetyBackupResponse.ok) {
            const continueWithoutBackup = await showDriveConfirm(
              `Safety backup failed: ${safetyBackupResponse.error}\n\nContinue restore anyway?`,
              { title: "Backup Failed", okText: "Continue", cancelText: "Cancel Restore" }
            );
            if (!continueWithoutBackup) {
              await refreshGoogleDriveStatus();
              return;
            }
          }
        }

        const selectedBackup = backups[0];
        if (!selectedBackup) {
          await refreshGoogleDriveStatus();
          return;
        }

        const confirmed = await showDriveConfirm(
          `Restore latest backup:\n${selectedBackup.name}\n${formatBackupDate(selectedBackup.createdTime)} • ${formatBackupSize(selectedBackup.size)}\n\nThis will merge/overwrite existing invoices. Continue?`,
          { title: "Confirm Restore", okText: "Restore", cancelText: "Cancel" }
        );
        if (!confirmed) {
          await refreshGoogleDriveStatus();
          return;
        }

        const response = await window.appApi.integration.backupRestore({
          fileId: selectedBackup.id,
          mode: "overwrite"
        });
        if (!response.ok) {
          showDrivePopup(`Restore failed: ${response.error}`);
          await refreshGoogleDriveStatus();
          return;
        }

        await loadHistoryRows();
        try {
          await loadTeamMembers();
        } catch (_error) {
        }
        updateTeamMemberOptions();
        renderTeamList();
        showDrivePopup("Backup restored.");
        await refreshGoogleDriveStatus();
      } catch (error) {
        showDrivePopup(error?.message || "Restore failed while loading backups.");
        await refreshGoogleDriveStatus();
      }
    });
  }

  function switchView(viewKey) {
    const next = VIEW_TITLES[viewKey] ? viewKey : "history";
    activeView = next;

    pages.forEach((page) => {
      page.classList.toggle("active", page.dataset.page === next);
    });

    navButtons.forEach((button) => {
      button.classList.toggle("active", button.dataset.view === next);
    });

    if (titleEl) {
      titleEl.textContent = VIEW_TITLES[next] || "Chitradarpan Planner";
    }

    if (next === "history") {
      loadHistoryRows();
    }

    if (next === "settings") {
      loadSettingsTrashRows();
      refreshGoogleDriveStatus().catch(() => {});
      refreshBackupPicker().catch(() => {});
      refreshAutoBackupControls().catch(() => {});
    }

    if (window.appApi?.navigate) {
      window.appApi.navigate(next).catch(() => {});
    }
  }

  function historyElements() {
    return {
      segmentSelector: document.getElementById("history-segment"),
      searchInput: document.getElementById("history-search"),
      rows: document.getElementById("history-rows"),
      status: document.getElementById("history-status")
    };
  }

  function getFormRefs(type) {
    return {
      form: document.getElementById(`${type}-form`),
      items: document.getElementById(`${type}-items`),
      status: document.getElementById(`${type}-status`),
      submit: document.getElementById(`${type}-submit`),
      editing: document.getElementById(`${type}-editing-label`),
      invoiceNumber: document.getElementById(`${type}-invoice-number`),
      itinerary: document.getElementById(`${type}-itinerary`),
      squadList: document.getElementById(`${type}-squad-list`),
      squadSearch: document.getElementById(`${type}-squad-search`),
      squadRole: document.getElementById(`${type}-squad-role`),
      paymentAmount: document.getElementById(`${type}-payment-amount`),
      paymentNote: document.getElementById(`${type}-payment-note`),
      paymentAddButton: document.getElementById(`${type}-add-payment`),
      paymentList: document.getElementById(`${type}-payments`)
    };
  }

  function setHistorySegmentForInvoice(invoice) {
    const segment = document.getElementById("history-segment");
    if (!segment) {
      return;
    }

    segment.value = invoice.status === "completed" ? "completed" : "pending";
  }

  function clearPreview(reason = "No invoice selected.") {
    previewInvoice = null;
    const sheet = document.getElementById("preview-sheet");
    const status = document.getElementById("preview-status");
    if (sheet) {
      sheet.innerHTML = `<div style="color:#111;font-size:14px;">${reason}</div>`;
    }
    if (status) {
      status.textContent = reason;
    }
  }

  function updateTeamMemberOptions() {
    const dataList = document.getElementById("team-member-options");
    if (!dataList) {
      return;
    }

    dataList.innerHTML = "";
    teamMembers.forEach((member) => {
      const option = document.createElement("option");
      option.value = member.name;
      option.label = `${member.role || "-"} ${member.phone ? `• ${member.phone}` : ""}`;
      dataList.appendChild(option);
    });
  }

  async function loadHistoryRows() {
    const { segmentSelector, searchInput, rows, status } = historyElements();
    if (!rows || !segmentSelector || !window.appApi) {
      return;
    }

    const segment = segmentSelector.value;
    const query = searchInput?.value || "";

    const result = await window.appApi.invoices.list({ segment, query });
    rows.innerHTML = "";

    if (!result.ok) {
      status.textContent = result.error;
      return;
    }

    status.textContent = `${result.data.length} invoice(s)`;

    result.data.forEach((invoice) => {
      const tr = document.createElement("tr");
      const isPending = invoice.status === "pending" && Number(invoice.due_amount) > 0;
      const statusLabel = isPending ? "pending" : invoice.status;

      tr.innerHTML = `
        <td>${invoice.invoice_number}</td>
        <td>${invoice.type}</td>
        <td>${invoice.client_name}</td>
        <td>${money(invoice.total_amount)}</td>
        <td>${money(invoice.paid_total)}</td>
        <td>${money(invoice.due_amount)}</td>
        <td><span class="badge ${statusLabel}">${statusLabel}</span></td>
        <td class="row"></td>
      `;

      const actionsCell = tr.querySelector("td:last-child");

      const action = (label, className, handler) => {
        const button = document.createElement("button");
        button.type = "button";
        button.textContent = label;
        button.className = className || "btn secondary";
        button.addEventListener("click", handler);
        actionsCell.appendChild(button);
      };

      action("Open", "btn secondary", async () => {
        await openInvoice(invoice.id);
      });

      action("Preview PDF", "btn secondary", async () => {
        await previewInvoiceById(invoice.id);
      });

      if (segment !== "trash" && invoice.status === "pending") {
        const button = document.createElement("button");
        button.type = "button";
        button.textContent = "Mark as Done";
        button.className = "btn secondary";

        const isReadyToComplete = Number(invoice.due_amount) === 0;
        button.disabled = !isReadyToComplete;
        if (!isReadyToComplete) {
          button.title = "Due must be 0 to mark as done.";
        }

        button.addEventListener("click", async () => {
          if (!isReadyToComplete) {
            return;
          }

          const markResult = await window.appApi.invoices.markComplete(invoice.id);
          if (!markResult.ok) {
            window.alert(markResult.error);
          }
          await loadHistoryRows();
        });

        actionsCell.appendChild(button);
      }

      if (segment === "pending" || segment === "completed" || segment === "all") {
        action("Trash", "btn secondary", async () => {
          await window.appApi.invoices.moveToTrash({ invoiceId: invoice.id, deletedBy: "desktop-user" });
          if (previewInvoice?.id === invoice.id) {
            clearPreview("Invoice moved to trash.");
          }
          await loadHistoryRows();
        });
      }

      if (segment === "trash") {
        action("Restore", "btn secondary", async () => {
          await window.appApi.invoices.restore(invoice.id);
          await loadHistoryRows();
        });

        action("Delete", "btn danger", async () => {
          if (!window.confirm("Permanently delete this invoice?")) {
            return;
          }

          await window.appApi.invoices.deletePermanent(invoice.id);
          if (previewInvoice?.id === invoice.id) {
            clearPreview("Invoice deleted. No invoice selected.");
          }
          await loadHistoryRows();
        });
      }

      rows.appendChild(tr);
    });
  }

  async function loadSettingsTrashRows() {
    const rows = document.getElementById("settings-trash-rows");
    const status = document.getElementById("settings-trash-status");
    if (!rows || !status || !window.appApi) {
      return;
    }

    const result = await window.appApi.invoices.list({ segment: "trash", query: "" });
    rows.innerHTML = "";

    if (!result.ok) {
      status.textContent = result.error;
      return;
    }

    status.textContent = `${result.data.length} invoice(s) in trash`;

    result.data.forEach((invoice) => {
      const tr = document.createElement("tr");
      tr.innerHTML = `
        <td>${invoice.invoice_number}</td>
        <td>${invoice.type}</td>
        <td>${invoice.client_name}</td>
        <td>${money(invoice.due_amount)}</td>
        <td class="row"></td>
      `;

      const actionsCell = tr.querySelector("td:last-child");

      const action = (label, className, handler) => {
        const button = document.createElement("button");
        button.type = "button";
        button.textContent = label;
        button.className = className || "btn secondary";
        button.addEventListener("click", handler);
        actionsCell.appendChild(button);
      };

      action("View", "btn secondary", async () => {
        await previewInvoiceById(invoice.id);
      });

      action("Restore", "btn secondary", async () => {
        const restoreResult = await window.appApi.invoices.restore(invoice.id);
        if (!restoreResult.ok) {
          window.alert(restoreResult.error);
          return;
        }
        await loadSettingsTrashRows();
        await loadHistoryRows();
      });

      action("Delete", "btn danger", async () => {
        if (!window.confirm("Permanently delete this invoice?")) {
          return;
        }

        const deleteResult = await window.appApi.invoices.deletePermanent(invoice.id);
        if (!deleteResult.ok) {
          window.alert(deleteResult.error);
          return;
        }

        if (previewInvoice?.id === invoice.id) {
          clearPreview("Invoice deleted. No invoice selected.");
        }
        await loadSettingsTrashRows();
        await loadHistoryRows();
      });

      rows.appendChild(tr);
    });
  }

  function addItemRow(container) {
    const row = document.createElement("div");
    row.className = "item-row";
    row.innerHTML = `
      <input type="text" name="description" placeholder="Description" />
      <input type="number" name="quantity" min="1" value="1" />
      <input type="number" name="unitPrice" min="0" step="0.01" placeholder="Unit price" />
      <button type="button" class="btn danger">Remove</button>
    `;

    row.querySelector("button")?.addEventListener("click", () => row.remove());
    container.appendChild(row);
  }

  function addItineraryRow(container) {
    const row = document.createElement("div");
    row.className = "itinerary-row";
    row.innerHTML = `
      <input type="text" name="itineraryTitle" placeholder="Title (Haldi, Ceremony)" />
      <input type="text" name="itineraryVenue" placeholder="Venue" />
      <input type="date" name="itineraryDate" />
      <input type="time" name="itineraryTime" />
      <button type="button" class="btn danger">Remove</button>
    `;

    row.querySelector("button")?.addEventListener("click", () => row.remove());
    container.appendChild(row);
  }

  function addItineraryRowFromData(container, entry) {
    addItineraryRow(container);
    const rows = Array.from(container.querySelectorAll(".itinerary-row"));
    const row = rows[rows.length - 1];
    row.querySelector("input[name='itineraryTitle']").value = entry.title || "";
    row.querySelector("input[name='itineraryVenue']").value = entry.venue || "";
    row.querySelector("input[name='itineraryDate']").value = entry.date || "";
    row.querySelector("input[name='itineraryTime']").value = entry.time || "";
  }

  function extractItinerary(container) {
    if (!container) {
      return [];
    }

    return Array.from(container.querySelectorAll(".itinerary-row"))
      .map((row) => ({
        title: row.querySelector("input[name='itineraryTitle']")?.value.trim() || "",
        venue: row.querySelector("input[name='itineraryVenue']")?.value.trim() || "",
        date: row.querySelector("input[name='itineraryDate']")?.value.trim() || "",
        time: row.querySelector("input[name='itineraryTime']")?.value.trim() || ""
      }))
      .filter((entry) => entry.title || entry.venue || entry.date || entry.time);
  }

  function addItemRowFromData(container, item) {
    addItemRow(container);
    const rows = Array.from(container.querySelectorAll(".item-row"));
    const row = rows[rows.length - 1];
    row.querySelector("input[name='description']").value = item.description || "";
    row.querySelector("input[name='quantity']").value = Number(item.quantity || 1);
    row.querySelector("input[name='unitPrice']").value = Number(item.unit_price ?? item.unitPrice ?? 0);
  }

  function extractItems(container) {
    return Array.from(container.querySelectorAll(".item-row"))
      .map((row) => ({
        description: row.querySelector("input[name='description']")?.value.trim(),
        quantity: Number(row.querySelector("input[name='quantity']")?.value || 0),
        unitPrice: Number(row.querySelector("input[name='unitPrice']")?.value || 0)
      }))
      .filter((item) => item.description && item.quantity > 0 && item.unitPrice >= 0);
  }

  function totalFromItems(items) {
    return items.reduce((sum, item) => sum + item.quantity * item.unitPrice, 0);
  }

  function renderSquad(type) {
    const refs = getFormRefs(type);
    if (!refs.squadList) {
      return;
    }

    refs.squadList.innerHTML = "";
    const squad = formState[type].squad;
    squad.forEach((member, index) => {
      const li = document.createElement("li");
      li.innerHTML = `<div><div>${member.name}</div><div class='muted'>${member.role || "-"}${member.phone ? ` • ${member.phone}` : ""}</div></div>`;
      const remove = document.createElement("button");
      remove.type = "button";
      remove.className = "btn danger";
      remove.textContent = "Remove";
      remove.addEventListener("click", () => {
        formState[type].squad = formState[type].squad.filter((_, i) => i !== index);
        renderSquad(type);
      });
      li.appendChild(remove);
      refs.squadList.appendChild(li);
    });
  }

  function renderPayments(type, payments) {
    const refs = getFormRefs(type);
    if (!refs.paymentList) {
      return;
    }

    refs.paymentList.innerHTML = "";
    (payments || []).forEach((payment) => {
      const li = document.createElement("li");
      li.innerHTML = `<div><div>${payment.payment_label}</div><div class='muted'>${payment.paid_on || "-"}${payment.note ? ` • ${payment.note}` : ""}</div></div><div>${money(payment.amount)}</div>`;
      refs.paymentList.appendChild(li);
    });
  }

  function clearForm(type) {
    const refs = getFormRefs(type);
    refs.form?.reset();
    formState[type].invoiceId = null;
    formState[type].squad = [];
    formState[type].termsText = getDefaultTermsText();

    if (refs.items) {
      refs.items.innerHTML = "";
      addItemRow(refs.items);
    }

    if (refs.itinerary) {
      refs.itinerary.innerHTML = "";
      if (type === "wedding") {
        addItineraryRow(refs.itinerary);
      }
    }

    if (refs.invoiceNumber) {
      refs.invoiceNumber.value = "Auto-generated on create";
    }

    if (refs.submit) {
      refs.submit.textContent = `Create ${type === "wedding" ? "Wedding" : "Birthday"} Invoice`;
    }

    if (refs.editing) {
      refs.editing.textContent = "Create mode";
    }

    if (refs.status) {
      refs.status.textContent = "";
    }

    if (refs.squadRole) {
      refs.squadRole.value = "";
    }

    renderSquad(type);
    renderPayments(type, []);
  }

  function populateForm(type, invoice) {
    const refs = getFormRefs(type);
    if (!refs.form) {
      return;
    }

    refs.form.querySelector("input[name='clientName']").value = invoice.client_name || "";
    refs.form.querySelector("input[name='clientPhone']").value = invoice.client_phone || "";
    refs.form.querySelector("input[name='clientEmail']").value = invoice.client_email || "";
    refs.form.querySelector("input[name='eventDate']").value = invoice.event_date || "";
    refs.form.querySelector("input[name='eventVenue']").value = invoice.event_venue || "";
    refs.form.querySelector("input[name='advanceAmount']").value = Number(invoice.advance_amount || 0);
    refs.form.querySelector("textarea[name='notes']").value = invoice.notes || "";

    refs.invoiceNumber.value = invoice.invoice_number || "";
    refs.submit.textContent = "Update Invoice";
    refs.editing.textContent = `Editing ${invoice.invoice_number}`;

    formState[type].invoiceId = invoice.id;
    formState[type].squad = Array.isArray(invoice.squad) ? invoice.squad : [];
    formState[type].termsText = String(invoice.terms_text || getDefaultTermsText());

    refs.items.innerHTML = "";
    (invoice.items || []).forEach((item) => addItemRowFromData(refs.items, item));
    if ((invoice.items || []).length === 0) {
      addItemRow(refs.items);
    }

    if (refs.itinerary) {
      refs.itinerary.innerHTML = "";
      const itinerary = Array.isArray(invoice.itinerary) ? invoice.itinerary : [];
      itinerary.forEach((entry) => addItineraryRowFromData(refs.itinerary, entry));
      if (itinerary.length === 0 && type === "wedding") {
        addItineraryRow(refs.itinerary);
      }
    }

    renderSquad(type);
    renderPayments(type, invoice.payments || []);
  }

  function buildPayload(type) {
    const refs = getFormRefs(type);
    const formData = new FormData(refs.form);
    const items = extractItems(refs.items);
    const itinerary = type === "wedding" ? extractItinerary(refs.itinerary) : [];
    return {
      type,
      clientName: String(formData.get("clientName") || "").trim(),
      clientPhone: String(formData.get("clientPhone") || "").trim(),
      clientEmail: String(formData.get("clientEmail") || "").trim(),
      eventDate: String(formData.get("eventDate") || "").trim() || undefined,
      eventVenue: String(formData.get("eventVenue") || "").trim() || undefined,
      itinerary,
      notes: String(formData.get("notes") || "").trim() || undefined,
      termsText: formState[type].invoiceId
        ? String(formState[type].termsText || getDefaultTermsText()).trim()
        : String(getDefaultTermsText()).trim(),
      advanceAmount: Number(formData.get("advanceAmount") || 0),
      totalAmount: totalFromItems(items),
      items,
      squad: formState[type].squad
    };
  }

  async function openInvoice(invoiceId) {
    const result = await window.appApi.invoices.get(invoiceId);
    if (!result.ok || !result.data) {
      window.alert(result.error || "Invoice not found");
      return;
    }

    const invoice = result.data;
    const target = invoice.type === "wedding" ? "wedding" : "birthday";
    populateForm(target, invoice);
    switchView(target);
  }

  function renderPreview(invoice) {
    const container = document.getElementById("preview-sheet");
    const status = document.getElementById("preview-status");
    if (!container || !status) {
      return;
    }

    const squad = Array.isArray(invoice.squad) ? invoice.squad : [];
    const itinerary = Array.isArray(invoice.itinerary) ? invoice.itinerary : [];
    container.innerHTML = `
      <div style="display:flex;justify-content:space-between;gap:12px;align-items:flex-start;">
        <div>
          <h2 style="margin:0;font-size:26px;">Invoice ${invoice.invoice_number}</h2>
          <div style="margin-top:6px;border:1px solid #111;display:inline-block;padding:2px 8px;font-size:11px;text-transform:uppercase;">${invoice.type}</div>
        </div>
        <div style="text-align:right;font-size:12px;">
          <div>Status: ${invoice.status}</div>
          <div>Due: ${money(invoice.due_amount)}</div>
        </div>
      </div>
      <div style="display:grid;grid-template-columns:1fr 1fr;gap:8px;margin-top:14px;font-size:13px;">
        <div><b>Client:</b> ${invoice.client_name || "-"}</div>
        <div><b>Event Date:</b> ${invoice.event_date || "-"}</div>
        <div><b>Venue:</b> ${invoice.event_venue || "-"}</div>
        <div><b>Advance:</b> ${money(invoice.advance_amount)}</div>
      </div>
      ${invoice.type === "wedding" ? `
      <h3 style="margin:16px 0 8px;">Itinerary</h3>
      <table>
        <thead><tr><th>Title</th><th>Venue</th><th>Date</th><th>Time</th></tr></thead>
        <tbody>
          ${itinerary.length
            ? itinerary
                .map((entry) => `<tr><td>${entry.title || "-"}</td><td>${entry.venue || "-"}</td><td>${entry.date || "-"}</td><td>${entry.time || "-"}</td></tr>`)
                .join("")
            : "<tr><td colspan='4'>-</td></tr>"}
        </tbody>
      </table>
      ` : ""}
      <h3 style="margin:16px 0 8px;">Items</h3>
      <table>
        <thead><tr><th>Description</th><th>Qty</th><th>Unit</th><th>Line</th></tr></thead>
        <tbody>
          ${(invoice.items || []).map((item) => `<tr><td>${item.description}</td><td>${item.quantity}</td><td>${money(item.unit_price ?? item.unitPrice)}</td><td>${money(item.line_total ?? (Number(item.quantity) * Number(item.unit_price ?? item.unitPrice)))}</td></tr>`).join("")}
        </tbody>
      </table>
      <h3 style="margin:16px 0 8px;">Squad</h3>
      <ul style="margin:0;padding-left:18px;">${squad.length ? squad.map((member) => `<li>${member.name}${member.role ? ` - ${member.role}` : ""}${member.phone ? ` • ${member.phone}` : ""}</li>`).join("") : "<li>-</li>"}</ul>
      <h3 style="margin:16px 0 8px;">Payments</h3>
      <table>
        <thead><tr><th>Label</th><th>Amount</th><th>Date</th><th>Note</th></tr></thead>
        <tbody>${(invoice.payments || []).map((payment) => `<tr><td>${payment.payment_label}</td><td>${money(payment.amount)}</td><td>${payment.paid_on || "-"}</td><td>${payment.note || ""}</td></tr>`).join("")}</tbody>
      </table>
      <div style="margin-top:14px;text-align:right;font-size:13px;">
        <div><b>Total:</b> ${money(invoice.total_amount)}</div>
        <div><b>Paid:</b> ${money(invoice.paid_total)}</div>
        <div><b>Due:</b> ${money(invoice.due_amount)}</div>
      </div>
    `;

    status.textContent = `Previewing ${invoice.invoice_number}`;
    previewInvoice = invoice;
  }

  async function previewInvoiceById(invoiceId) {
    const result = await window.appApi.invoices.get(invoiceId);
    if (!result.ok || !result.data) {
      clearPreview("Selected invoice no longer exists.");
      switchView("pdfPreview");
      return;
    }

    renderPreview(result.data);
    switchView("pdfPreview");
  }

  function findTeamMemberByName(value) {
    const needle = String(value || "").trim().toLowerCase();
    if (!needle) {
      return null;
    }

    return (
      teamMembers.find((member) => member.name.toLowerCase() === needle) ||
      teamMembers.find((member) => member.name.toLowerCase().includes(needle)) ||
      null
    );
  }

  function bindInvoiceForm(type) {
    const refs = getFormRefs(type);
    if (!refs.form || !refs.items) {
      return;
    }

    refs.form.addEventListener("submit", async (event) => {
      event.preventDefault();
      const payload = buildPayload(type);
      const isUpdate = Boolean(formState[type].invoiceId);

      if (!payload.clientName) {
        refs.status.textContent = "Client name is required.";
        return;
      }

      if (!payload.clientPhone) {
        refs.status.textContent = "Client phone is required.";
        return;
      }

      if (!payload.clientEmail) {
        refs.status.textContent = "Client email is required.";
        return;
      }

      if (type === "wedding") {
        const hasInvalidItinerary = payload.itinerary.some((entry) => !entry.venue || !entry.date);
        if (hasInvalidItinerary) {
          refs.status.textContent = "Each itinerary row requires both venue and date.";
          return;
        }
      }

      if (payload.totalAmount <= 0) {
        refs.status.textContent = "Invoice total must be greater than 0.";
        return;
      }

      if (payload.items.length === 0) {
        refs.status.textContent = "Add at least one item.";
        return;
      }

      let response;
      if (formState[type].invoiceId) {
        response = await window.appApi.invoices.update({
          invoiceId: formState[type].invoiceId,
          ...payload
        });
      } else {
        response = await window.appApi.invoices.create(payload);
      }

      if (!response.ok) {
        refs.status.textContent = response.error;
        return;
      }

      if (isUpdate) {
        refs.status.textContent = `Saved ${response.data.invoice_number} successfully.`;
        populateForm(type, response.data);
      } else {
        clearForm(type);
        refs.status.textContent = `Saved ${response.data.invoice_number}. Form is ready for new entry.`;
      }

      await loadHistoryRows();

      if (!formState[type].invoiceId || response.data.id === formState[type].invoiceId) {
        setHistorySegmentForInvoice(response.data);
      }
    });

    refs.paymentAddButton?.addEventListener("click", async () => {
      const invoiceId = formState[type].invoiceId;
      if (!invoiceId) {
        window.alert("Open or create an invoice first.");
        return;
      }

      const amount = Number(refs.paymentAmount?.value || 0);
      if (!amount || Number.isNaN(amount)) {
        window.alert("Enter a valid payment amount.");
        return;
      }

      const note = refs.paymentNote?.value || "";
      const paymentResult = await window.appApi.payments.add({ invoiceId, amount, note });
      if (!paymentResult.ok) {
        window.alert(paymentResult.error);
        return;
      }

      if (refs.paymentAmount) refs.paymentAmount.value = "";
      if (refs.paymentNote) refs.paymentNote.value = "";
      await openInvoice(invoiceId);
      await loadHistoryRows();
    });

    refs.form.querySelector("[data-clear-form]")?.addEventListener("click", () => {
      clearForm(type);
    });

    refs.squadSearch?.addEventListener("input", () => {
      const member = findTeamMemberByName(refs.squadSearch.value);
      if (refs.squadRole) {
        refs.squadRole.value = member?.role || "";
      }
    });

    refs.form.querySelector("[data-add-squad]")?.addEventListener("click", () => {
      const member = findTeamMemberByName(refs.squadSearch?.value || "");
      if (!member) {
        window.alert("Search and select a team member by name.");
        return;
      }

      const exists = formState[type].squad.some((item) => item.name.toLowerCase() === member.name.toLowerCase());
      if (exists) {
        window.alert("This member is already in the squad.");
        return;
      }

      formState[type].squad.push({
        name: member.name,
        role: member.role || "",
        phone: member.phone || ""
      });

      if (refs.squadSearch) refs.squadSearch.value = "";
      if (refs.squadRole) refs.squadRole.value = "";
      renderSquad(type);
    });
  }

  function renderSimpleList(containerId, values, onRemove) {
    const container = document.getElementById(containerId);
    if (!container) {
      return;
    }

    container.innerHTML = "";
    values.forEach((entry, index) => {
      const li = document.createElement("li");
      li.innerHTML = `<div><div>${entry.name}</div><div class='muted'>${entry.role || "-"}${entry.phone ? ` • ${entry.phone}` : ""}</div></div>`;
      li.style.cursor = "pointer";
      li.addEventListener("click", () => showTeamMemberEvents(entry));
      const remove = document.createElement("button");
      remove.type = "button";
      remove.className = "btn danger";
      remove.textContent = "Remove";
      remove.addEventListener("click", (event) => {
        event.stopPropagation();
        onRemove(index);
      });
      li.appendChild(remove);
      container.appendChild(li);
    });
  }

  async function showTeamMemberEvents(member) {
    const statusEl = document.getElementById("team-events-status");
    const listEl = document.getElementById("team-events-list");
    if (!statusEl || !listEl) {
      return;
    }

    if (!member?.id || !supportsTeamMemberApi()) {
      statusEl.textContent = "No event history available.";
      listEl.innerHTML = "";
      return;
    }

    statusEl.textContent = `Loading events for ${member.name}...`;
    const response = await window.appApi.teamMembers.events(member.id);
    if (!response.ok) {
      statusEl.textContent = response.error || "Failed to load event history.";
      listEl.innerHTML = "";
      return;
    }

    const events = Array.isArray(response.data) ? response.data : [];
    if (!events.length) {
      statusEl.textContent = `${member.name} has no linked events yet.`;
      listEl.innerHTML = "";
      return;
    }

    statusEl.textContent = `${member.name} participated in ${events.length} event(s).`;
    listEl.innerHTML = "";
    events.forEach((event) => {
      const li = document.createElement("li");
      li.innerHTML = `
        <div>
          <div>${event.invoice_number || "-"} • ${String(event.type || "").toUpperCase()}</div>
          <div class='muted'>${event.client_name || "-"} • ${event.event_date || event.created_at || "-"}${event.event_venue ? ` • ${event.event_venue}` : ""}</div>
        </div>
        <span class='badge'>${event.assigned_role || member.role || "Member"}</span>
      `;
      listEl.appendChild(li);
    });
  }

  function renderTeamList() {
    renderSimpleList("team-list", teamMembers, async (index) => {
      const member = teamMembers[index];
      if (!member?.id) {
        return;
      }

      if (!supportsTeamMemberApi()) {
        teamMembers = teamMembers.filter((_, currentIndex) => currentIndex !== index);
        saveTeamMembersFallback();
        updateTeamMemberOptions();
        renderTeamList();
        return;
      }

      const response = await window.appApi.teamMembers.delete(member.id);
      if (!response.ok) {
        window.alert(response.error);
        return;
      }

      await loadTeamMembers();
      updateTeamMemberOptions();
      renderTeamList();
    });
  }

  function bindTopActions() {
    document.getElementById("top-export-json")?.addEventListener("click", async () => {
      const result = await window.appApi.integration.exportJson();
      if (!result.ok) {
        window.alert(result.error);
      }
    });

    document.getElementById("top-import-json")?.addEventListener("click", async () => {
      const result = await window.appApi.integration.importJson({ mode: "skip" });
      if (!result.ok) {
        window.alert(result.error);
        return;
      }

      await loadHistoryRows();
      try {
        await loadTeamMembers();
      } catch (_error) {
      }
      updateTeamMemberOptions();
      renderTeamList();
    });

    document.getElementById("top-backup-now")?.addEventListener("click", async () => {
      const result = await window.appApi.integration.backupNow();
      if (!result.ok) {
        window.alert(result.error);
        return;
      }

      window.alert("Backup complete.");
    });

    document.getElementById("preview-export-pdf")?.addEventListener("click", async () => {
      if (!previewInvoice?.id) {
        window.alert("No invoice selected for preview.");
        return;
      }

      const exists = await window.appApi.invoices.get(previewInvoice.id);
      if (!exists.ok || !exists.data) {
        clearPreview("Selected invoice no longer exists.");
        window.alert("The previewed invoice no longer exists.");
        return;
      }

      const result = await window.appApi.integration.exportPdf({
        invoiceId: previewInvoice.id,
        fileName: `${previewInvoice.invoice_number}.pdf`
      });
      if (!result.ok) {
        window.alert(result.error);
      }
    });

    document.getElementById("preview-open-invoice")?.addEventListener("click", async () => {
      if (!previewInvoice?.id) {
        window.alert("No source invoice selected.");
        return;
      }

      await openInvoice(previewInvoice.id);
    });
  }

  function bindListActions() {
    document.getElementById("team-add")?.addEventListener("click", async () => {
      const nameEl = document.getElementById("team-name");
      const roleEl = document.getElementById("team-role");
      const phoneEl = document.getElementById("team-phone");
      const name = nameEl?.value.trim();
      const role = roleEl?.value.trim();
      const phone = phoneEl?.value.trim();

      if (!name) {
        window.alert("Team member name is required.");
        return;
      }

      if (!phone) {
        window.alert("Phone number is required.");
        return;
      }

      if (!supportsTeamMemberApi()) {
        const existingIndex = teamMembers.findIndex((member) => member.name.toLowerCase() === name.toLowerCase());
        if (existingIndex >= 0) {
          teamMembers[existingIndex] = {
            ...teamMembers[existingIndex],
            name,
            role: role || "Unassigned",
            phone
          };
        } else {
          teamMembers.push({
            id: Date.now(),
            name,
            role: role || "Unassigned",
            phone
          });
        }

        saveTeamMembersFallback();

        if (nameEl) nameEl.value = "";
        if (roleEl) roleEl.value = "";
        if (phoneEl) phoneEl.value = "";

        updateTeamMemberOptions();
        renderTeamList();
        return;
      }

      const response = await window.appApi.teamMembers.upsert({
        name,
        role: role || "Unassigned",
        phone
      });
      if (!response.ok) {
        window.alert(response.error);
        return;
      }

      await loadTeamMembers();

      if (nameEl) nameEl.value = "";
      if (roleEl) roleEl.value = "";
      if (phoneEl) phoneEl.value = "";

      updateTeamMemberOptions();
      renderTeamList();
    });
  }

  function ensureTeamFormEditable() {
    ["team-name", "team-role", "team-phone"].forEach((id) => {
      const input = document.getElementById(id);
      if (!input) {
        return;
      }

      input.readOnly = false;
      input.disabled = false;
    });
  }

  function bindNavigation() {
    navButtons.forEach((button) => {
      button.addEventListener("click", () => switchView(button.dataset.view));
    });
  }

  function bindHistoryFilters() {
    document.getElementById("history-segment")?.addEventListener("change", loadHistoryRows);
    document.getElementById("history-search")?.addEventListener("input", loadHistoryRows);
    document.getElementById("history-open-trash")?.addEventListener("click", () => {
      const segment = document.getElementById("history-segment");
      if (segment) {
        segment.value = "trash";
      }
      loadHistoryRows();
    });
    document.getElementById("history-open-active")?.addEventListener("click", () => {
      const segment = document.getElementById("history-segment");
      if (segment) {
        segment.value = "all";
      }
      loadHistoryRows();
    });
  }

  function bindAddItemButtons() {
    document.querySelectorAll("[data-add-item]").forEach((button) => {
      button.addEventListener("click", () => {
        const key = button.getAttribute("data-add-item");
        const container = document.getElementById(`${key}-items`);
        if (container) {
          addItemRow(container);
        }
      });
    });
  }

  function bindAddItineraryButtons() {
    document.querySelectorAll("[data-add-itinerary]").forEach((button) => {
      button.addEventListener("click", () => {
        const key = button.getAttribute("data-add-itinerary");
        const container = document.getElementById(`${key}-itinerary`);
        if (container) {
          addItineraryRow(container);
        }
      });
    });
  }

  async function setupInitialRows() {
    try {
      await loadTeamMembers();
    } catch (_error) {
      teamMembers = [];
    }
    clearForm("wedding");
    clearForm("birthday");
    clearPreview();
    updateTeamMemberOptions();
    renderTeamList();
  }

  async function init() {
    if (!window.appApi) {
      window.alert("Desktop API unavailable. Please restart the app.");
      return;
    }

    bindNavigation();
    bindThemeToggle();
    bindTopActions();
    bindHistoryFilters();
    bindAddItemButtons();
    bindAddItineraryButtons();
    bindPdfDefaultTermsActions();
    bindGoogleDriveSettingsActions();
    bindListActions();
    ensureTeamFormEditable();
    await setupInitialRows();
    loadDefaultTermsUI();
    await refreshGoogleDriveStatus();
    await refreshAutoBackupControls();

    bindInvoiceForm("wedding");
    bindInvoiceForm("birthday");

    const activeResult = await window.appApi.getActiveView();
    const nextView = activeResult?.view === "customizeWedding" ? "settings" : activeResult?.view;
    if (nextView && VIEW_TITLES[nextView]) {
      switchView(nextView);
    } else {
      switchView(activeView);
    }
  }

  document.addEventListener("DOMContentLoaded", init);
})();
