/**
 * MR Shop - Google Apps Script Web App Entrypoint
 * Deploy as Web App: Execute as "Me", Who has access "Anyone" (or restrict within Workspace).
 * Security: Set Script Property "MR_SHOP_API_TOKEN" in Project Settings to require a shared secret token.
 */
function verifyOptionalApiToken(providedToken) {
  var configured = PropertiesService.getScriptProperties().getProperty("MR_SHOP_API_TOKEN");
  if (!configured || String(configured).trim() === "") {
    return true; // Backwards-compatible when owner has not configured a token yet
  }
  var expected = String(configured).trim();
  var actual = String(providedToken || "").trim();
  if (expected.length !== actual.length) return false;
  var diff = 0;
  for (var i = 0; i < expected.length; i++) {
    diff |= expected.charCodeAt(i) ^ actual.charCodeAt(i);
  }
  return diff === 0;
}

function isValidSpreadsheetIdFormat(id) {
  if (!id || String(id).trim() === "") return true;
  return /^[a-zA-Z0-9_-]{10,120}$/.test(String(id).trim());
}

function doGet(e) {
  try {
    var params = (e && e.parameter) ? e.parameter : {};
    if (!verifyOptionalApiToken(params.apiToken)) {
      return jsonResponse({ ok: false, error: "Unauthorized" });
    }
    var action = params.action ? String(params.action) : "status";
    if (!isValidSpreadsheetIdFormat(params.spreadsheetId)) {
      return jsonResponse({ ok: false, error: "Invalid spreadsheetId format" });
    }
    var ss = getTargetSpreadsheet(params.spreadsheetId || "");
    ensureAllSheetsInitialized(ss);
    if (action === "summary") {
      return jsonResponse({ ok: true, summary: buildSpreadsheetSummary(ss) });
    }
    return jsonResponse({
      ok: true,
      app: MR_SHOP_CONFIG.APP_NAME,
      version: MR_SHOP_CONFIG.API_VERSION,
      spreadsheetName: ss.getName(),
      sheetsInitialized: MR_SHOP_CONFIG.REQUIRED_SHEETS.length
    });
  } catch (err) {
    Logger.log("doGet error: " + err);
    return jsonResponse({ ok: false, error: "Request failed" });
  }
}

function doPost(e) {
  try {
    if (!e || !e.postData || !e.postData.contents) {
      return jsonResponse({ ok: false, error: "Empty request body" });
    }
    if (e.postData.contents.length > 2 * 1024 * 1024) {
      return jsonResponse({ ok: false, error: "Payload too large" });
    }
    var req = JSON.parse(e.postData.contents);
    if (!verifyOptionalApiToken(req.apiToken)) {
      return jsonResponse({ ok: false, error: "Unauthorized" });
    }
    if (!isValidSpreadsheetIdFormat(req.spreadsheetId)) {
      return jsonResponse({ ok: false, error: "Invalid spreadsheetId format" });
    }
    var ss = getTargetSpreadsheet(req.spreadsheetId || "");
    if (!ss) {
      return jsonResponse({ ok: false, error: "Spreadsheet not found. Provide valid spreadsheetId or bind script." });
    }

    if (req.action === "ping") {
      ensureAllSheetsInitialized(ss);
      return jsonResponse({
        ok: true,
        message: "Connected & 15 sheets verified",
        spreadsheetName: ss.getName(),
        sheetsInitialized: MR_SHOP_CONFIG.REQUIRED_SHEETS.length
      });
    }

    if (req.action === "syncBatch") {
      if (!Array.isArray(req.events)) {
        return jsonResponse({ ok: false, error: "events must be an array" });
      }
      if (req.events.length > 500) {
        return jsonResponse({ ok: false, error: "Batch exceeds maximum limit (500 events)" });
      }
      var result = handleBatchSync(ss, req.events);
      return jsonResponse(result);
    }

    if (req.action === "summary") {
      return jsonResponse({ ok: true, summary: buildSpreadsheetSummary(ss) });
    }

    return jsonResponse({ ok: false, error: "Unknown action" });
  } catch (err) {
    Logger.log("doPost error: " + err);
    return jsonResponse({ ok: false, error: "Request failed" });
  }
}

function jsonResponse(obj) {
  return ContentService
    .createTextOutput(JSON.stringify(obj))
    .setMimeType(ContentService.MimeType.JSON);
}
