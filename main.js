// main.js
const { app, BrowserWindow, ipcMain, dialog, safeStorage, Notification } = require("electron");
const { spawn } = require("child_process");
const path = require("path");
const fs = require("fs");
require("./invoice-ipc");
const os = require("os");
const { autoUpdater } = require("electron-updater");
const {
  WORKER_ARG,
  normalizeQuestionsWorkerSettings,
  resolveQuestionsWorkerPaths,
  readQuestionsWorkerState,
  writeQuestionsWorkerState,
  appendQuestionsWorkerLog,
  isProcessRunning,
  createQuestionsWorkerRuntime,
} = require("./background/idosellQuestionsWorker");

app.setPath("userData", path.join(os.homedir(), "AppData", "Local", "ESUS-Quote"));

let splashWin = null;
let win = null;
let appIsQuitting = false;
let windowCloseApproved = false;
const idosellOpenApiCache = new Map();
const idosellProductSearchCache = new Map();
const IDOSELL_PRODUCT_SEARCH_CACHE_VERSION = "v4";
const IDOSELL_CUSTOMER_QUESTIONS_FEATURE_ENABLED = false;
const IAI_ORDERS_OPEN_STATUSES = [
  "new",
  "payment_waiting",
  "delivery_waiting",
  "on_order",
  "packed",
  "packed_fulfillment",
  "packed_ready",
  "ready",
  "wait_for_dispatch",
  "suspended",
];

function closeSplash() {
  if (splashWin && !splashWin.isDestroyed()) {
    splashWin.destroy();
  }
  splashWin = null;
}

function showMain() {
  if (win && !win.isDestroyed() && !win.isVisible()) {
    win.show();
  }
}

let splashClosed = false;
function closeSplashOnce() {
  if (splashClosed) return;
  splashClosed = true;
  closeSplash();
}

function todayYMD() {
  const d = new Date();
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, "0");
  const day = String(d.getDate()).padStart(2, "0");
  return `${y}-${m}-${day}`;
}

function createSplash() {
  splashWin = new BrowserWindow({
    width: 480,
    height: 300,
    frame: false,
    resizable: false,
    movable: true,
    minimizable: false,
    maximizable: false,
    closable: false,
    alwaysOnTop: true,
    show: true,
    center: true,
    backgroundColor: "#171b21",
  });

  splashWin.loadFile(path.join(__dirname, "renderer", "splash.html"));
  splashWin.on("closed", () => (splashWin = null));
}

function createWindow() {
  win = new BrowserWindow({
    width: 1400,
    height: 900,
    frame: false,
    show: false,
    titleBarStyle: "hidden",
    backgroundColor: "#171b21",
    icon: path.join(__dirname, "renderer", "assets", "favicon.ico"),
    webPreferences: {
      preload: path.join(__dirname, "preload.js"),
      contextIsolation: true,
      nodeIntegration: false,
    },
  });

  win.loadFile(path.join(__dirname, "renderer", "index.html"));

  win.on("close", (event) => {
    if (appIsQuitting || windowCloseApproved || win?.isDestroyed()) return;
    event.preventDefault();
    win.webContents.send("window:close-requested");
  });

  win.on("closed", () => {
    windowCloseApproved = false;
    win = null;
  });

  win.webContents.on("did-finish-load", () => {
    closeSplashOnce();
    showMain();
  });

  win.once("ready-to-show", () => {
    closeSplashOnce();
    showMain();
  });

  setTimeout(() => {
    closeSplashOnce();
    showMain();
  }, 8000);
}

function getSettingsPath() {
  return path.join(app.getPath("userData"), "user-settings.json");
}

function defaultUserSettings() {
  return {
    initials: "",
    offerSeq: {},
    profile: null,
    docDefaults: { offerCcy: "PLN", lang: "pl", vatCode: "23" },
    modulePrefs: {
      visibility: {
        pmReport: true,
        iaiOrders: true,
        invoicesDe: false,
      },
      iaiOrders: {
        lang: "pl",
        orderItemSerials: {},
      },
    },
    integrations: {
      idosell: {
        enabled: true,
        baseUrl: "",
        customerQuestions: {
          enabled: false,
          notificationsEnabled: true,
          intervalMinutes: 10,
          startWithSystem: false,
        },
      },
    },
  };
}

function normalizeQuestionsWorkerSettingsForApp(raw) {
  const next = normalizeQuestionsWorkerSettings(raw);
  if (IDOSELL_CUSTOMER_QUESTIONS_FEATURE_ENABLED) return next;
  return {
    ...next,
    enabled: false,
    startWithSystem: false,
  };
}

function buildQuestionsWorkerParkedStatus(status = {}) {
  return {
    ...status,
    enabled: false,
    startWithSystem: false,
    isRunning: false,
    pid: 0,
    mode: "parked",
    lastError: "",
    lastMessage: "Modul pytan od klientow jest tymczasowo zaparkowany.",
    customerQuestionsFeatureEnabled: false,
  };
}

function idosellApiKeyPath() {
  return path.join(app.getPath("userData"), "idosell-api-key.dat");
}

function persistEncryptedIdoSellApiKey(apiKey) {
  const secret = String(apiKey || "").trim();
  const secretPath = idosellApiKeyPath();

  if (!secret) {
    deleteFileIfExists(secretPath);
    return false;
  }

  if (!safeStorage.isEncryptionAvailable()) {
    throw new Error("Szyfrowanie systemowe nie jest dostępne na tym urządzeniu.");
  }

  fs.mkdirSync(path.dirname(secretPath), { recursive: true });
  const payload = {
    scheme: "electron-safe-storage",
    value: safeStorage.encryptString(secret).toString("base64"),
  };
  fs.writeFileSync(secretPath, JSON.stringify(payload, null, 2), "utf-8");
  return true;
}

function readEncryptedIdoSellApiKey() {
  const secretPath = idosellApiKeyPath();
  if (!fs.existsSync(secretPath)) return "";

  try {
    const raw = JSON.parse(fs.readFileSync(secretPath, "utf-8"));
    const value = String(raw?.value || "").trim();
    if (!value) return "";
    if (!safeStorage.isEncryptionAvailable()) return "";
    return safeStorage.decryptString(Buffer.from(value, "base64")).trim();
  } catch {
    return "";
  }
}

function migratePlaintextIdoSellApiKey(settings) {
  const plaintext = String(settings?.integrations?.idosell?.apiKey || "").trim();
  if (!plaintext) return settings;

  persistEncryptedIdoSellApiKey(plaintext);

  const next = {
    ...(settings || {}),
    integrations: {
      ...(settings?.integrations || {}),
      idosell: {
        ...(settings?.integrations?.idosell || {}),
      },
    },
  };
  delete next.integrations.idosell.apiKey;
  writeJsonSafe(getSettingsPath(), next);
  return next;
}

function sanitizeSettingsForRenderer(settings) {
  const next = mergeUserSettings(settings, {});
  const hasApiKey = !!readEncryptedIdoSellApiKey();

  next.integrations = {
      ...(next.integrations || {}),
      idosell: {
        ...(next.integrations?.idosell || {}),
        apiKey: "",
        enabled: next.integrations?.idosell?.enabled !== false,
        customerQuestions: normalizeQuestionsWorkerSettingsForApp(
        next.integrations?.idosell?.customerQuestions
      ),
      hasApiKey,
      customerQuestionsFeatureEnabled: IDOSELL_CUSTOMER_QUESTIONS_FEATURE_ENABLED,
    },
  };

  return next;
}

function readJsonSafe(p, fallback) {
  try {
    if (!fs.existsSync(p)) return fallback;
    return JSON.parse(fs.readFileSync(p, "utf-8"));
  } catch {
    return fallback;
  }
}

function writeJsonSafe(p, data) {
  fs.mkdirSync(path.dirname(p), { recursive: true });
  fs.writeFileSync(p, JSON.stringify(data, null, 2), "utf-8");
}

function deleteFileIfExists(p) {
  if (fs.existsSync(p)) fs.unlinkSync(p);
}

function mergeUserSettings(current, patch) {
  const defaults = defaultUserSettings();
  return {
    ...defaults,
    ...(current || {}),
    ...(patch || {}),
    offerSeq: { ...(defaults.offerSeq || {}), ...(current?.offerSeq || {}), ...(patch?.offerSeq || {}) },
    profile: patch?.profile
      ? { ...(defaults.profile || {}), ...(current?.profile || {}), ...patch.profile }
      : current?.profile ?? defaults.profile,
    docDefaults: patch?.docDefaults
      ? { ...(defaults.docDefaults || {}), ...(current?.docDefaults || {}), ...patch.docDefaults }
      : current?.docDefaults || defaults.docDefaults,
    modulePrefs: patch?.modulePrefs
      ? {
          ...(defaults.modulePrefs || {}),
          ...(current?.modulePrefs || {}),
          ...patch.modulePrefs,
          visibility: {
            ...(defaults.modulePrefs?.visibility || {}),
            ...(current?.modulePrefs?.visibility || {}),
            ...(patch?.modulePrefs?.visibility || {}),
          },
          iaiOrders: {
            ...(defaults.modulePrefs?.iaiOrders || {}),
            ...(current?.modulePrefs?.iaiOrders || {}),
            ...(patch?.modulePrefs?.iaiOrders || {}),
            orderItemSerials: Object.prototype.hasOwnProperty.call(
              patch?.modulePrefs?.iaiOrders || {},
              "orderItemSerials"
            )
              ? { ...(patch?.modulePrefs?.iaiOrders?.orderItemSerials || {}) }
              : {
                  ...(defaults.modulePrefs?.iaiOrders?.orderItemSerials || {}),
                  ...(current?.modulePrefs?.iaiOrders?.orderItemSerials || {}),
                },
          },
        }
      : {
          ...(defaults.modulePrefs || {}),
          ...(current?.modulePrefs || {}),
          visibility: {
            ...(defaults.modulePrefs?.visibility || {}),
            ...(current?.modulePrefs?.visibility || {}),
          },
          iaiOrders: {
            ...(defaults.modulePrefs?.iaiOrders || {}),
            ...(current?.modulePrefs?.iaiOrders || {}),
            orderItemSerials: {
              ...(defaults.modulePrefs?.iaiOrders?.orderItemSerials || {}),
              ...(current?.modulePrefs?.iaiOrders?.orderItemSerials || {}),
            },
          },
        },
    integrations: {
      ...(defaults.integrations || {}),
      ...(current?.integrations || {}),
      ...(patch?.integrations || {}),
      idosell: {
        ...(defaults.integrations?.idosell || {}),
        ...(current?.integrations?.idosell || {}),
        ...(patch?.integrations?.idosell || {}),
        customerQuestions: normalizeQuestionsWorkerSettingsForApp(
          patch?.integrations?.idosell?.customerQuestions ??
            current?.integrations?.idosell?.customerQuestions ??
            defaults.integrations?.idosell?.customerQuestions
        ),
      },
    },
  };
}

function isQuestionsWorkerProcess() {
  return process.argv.includes(WORKER_ARG);
}

function getQuestionsWorkerPaths() {
  return resolveQuestionsWorkerPaths(app.getPath("userData"));
}

function readCurrentUserSettings() {
  return migratePlaintextIdoSellApiKey(
    mergeUserSettings(readJsonSafe(getSettingsPath(), defaultUserSettings()), {})
  );
}

function getQuestionsWorkerSettings(settings = readCurrentUserSettings()) {
  return normalizeQuestionsWorkerSettingsForApp(
    settings?.integrations?.idosell?.customerQuestions
  );
}

function buildQuestionsWorkerLaunchConfig() {
  if (app.isPackaged) {
    return {
      path: process.execPath,
      args: [WORKER_ARG],
    };
  }

  return {
    path: process.execPath,
    args: [app.getAppPath(), WORKER_ARG],
  };
}

function readQuestionsWorkerStatus() {
  const settings = readCurrentUserSettings();
  const workerSettings = getQuestionsWorkerSettings(settings);
  const state = readQuestionsWorkerState(getQuestionsWorkerPaths().statePath);
  const hasApiKey = !!readEncryptedIdoSellApiKey();
  const baseUrl = String(settings?.integrations?.idosell?.baseUrl || "").trim();
  const running = isProcessRunning(state?.pid);

  const next = {
    ...state,
    enabled: workerSettings.enabled,
    notificationsEnabled: workerSettings.notificationsEnabled,
    intervalMinutes: workerSettings.intervalMinutes,
    startWithSystem: workerSettings.startWithSystem,
    isRunning: running,
    pid: running ? Number(state?.pid || 0) : 0,
    idosellEnabled: settings?.integrations?.idosell?.enabled !== false,
    baseUrlConfigured: !!baseUrl,
    hasApiKey,
  };

  if (!IDOSELL_CUSTOMER_QUESTIONS_FEATURE_ENABLED) {
    return buildQuestionsWorkerParkedStatus(next);
  }

  return next;
}

function syncQuestionsWorkerAutoStart(settings = readCurrentUserSettings()) {
  if (!IDOSELL_CUSTOMER_QUESTIONS_FEATURE_ENABLED) {
    app.setLoginItemSettings({ openAtLogin: false });
    return;
  }
  const workerSettings = getQuestionsWorkerSettings(settings);
  const launch = buildQuestionsWorkerLaunchConfig();
  app.setLoginItemSettings({
    openAtLogin: workerSettings.enabled && workerSettings.startWithSystem,
    path: launch.path,
    args: launch.args,
  });
}

function spawnQuestionsWorkerProcess(source = "manual") {
  const status = readQuestionsWorkerStatus();
  const { statePath, logPath } = getQuestionsWorkerPaths();
  const launch = buildQuestionsWorkerLaunchConfig();

  if (status.isRunning && status.pid > 0) {
    return status;
  }

  appendQuestionsWorkerLog(
    logPath,
    `Spawn requested from ${source}. path=${launch.path} args=${launch.args.join(" ")}`
  );
  writeQuestionsWorkerState(statePath, {
    pid: 0,
    mode: "starting",
    lastMessage: `Uruchamianie workera (${source})...`,
    lastError: "",
  });

  const child = spawn(launch.path, launch.args, {
    detached: true,
    stdio: "ignore",
    windowsHide: true,
  });
  child.unref();

  return readQuestionsWorkerStatus();
}

function stopQuestionsWorkerProcess(reason = "Worker zatrzymany z aplikacji.") {
  const { statePath, logPath } = getQuestionsWorkerPaths();
  const status = readQuestionsWorkerStatus();

  if (status.pid && status.isRunning) {
    try {
      process.kill(status.pid);
      appendQuestionsWorkerLog(logPath, `Stop signal sent to pid=${status.pid}.`);
    } catch (error) {
      appendQuestionsWorkerLog(
        logPath,
        `Stop signal failed for pid=${status.pid}: ${String(error?.message || error)}`
      );
    }
  }

  writeQuestionsWorkerState(statePath, {
    pid: 0,
    mode: "stopped",
    lastExitAt: new Date().toISOString(),
    lastHeartbeatAt: new Date().toISOString(),
    lastMessage: reason,
    nextCheckAt: "",
  });

  return readQuestionsWorkerStatus();
}

function restartQuestionsWorkerProcess(reason = "restart") {
  if (!IDOSELL_CUSTOMER_QUESTIONS_FEATURE_ENABLED) {
    stopQuestionsWorkerProcess("Modul pytan od klientow jest zaparkowany.");
    return readQuestionsWorkerStatus();
  }
  stopQuestionsWorkerProcess(`Restart workera (${reason}).`);
  const settings = readCurrentUserSettings();
  const workerSettings = getQuestionsWorkerSettings(settings);
  if (!workerSettings.enabled) {
    return readQuestionsWorkerStatus();
  }
  return spawnQuestionsWorkerProcess(reason);
}

function syncQuestionsWorkerLifecycle(settings = readCurrentUserSettings(), source = "sync") {
  if (isQuestionsWorkerProcess()) return readQuestionsWorkerStatus();

  if (!IDOSELL_CUSTOMER_QUESTIONS_FEATURE_ENABLED) {
    syncQuestionsWorkerAutoStart(settings);
    return stopQuestionsWorkerProcess("Modul pytan od klientow jest zaparkowany.");
  }

  syncQuestionsWorkerAutoStart(settings);
  const workerSettings = getQuestionsWorkerSettings(settings);

  if (!workerSettings.enabled) {
    return stopQuestionsWorkerProcess("Worker wylaczony w ustawieniach.");
  }

  const status = readQuestionsWorkerStatus();
  if (!status.isRunning) {
    return spawnQuestionsWorkerProcess(source);
  }

  return status;
}

async function runQuestionsWorkerProcess() {
  if (!IDOSELL_CUSTOMER_QUESTIONS_FEATURE_ENABLED) {
    app.quit();
    return;
  }

  const { statePath, logPath } = getQuestionsWorkerPaths();
  const currentState = readQuestionsWorkerState(statePath);

  if (
    currentState?.pid &&
    Number(currentState.pid) !== process.pid &&
    isProcessRunning(currentState.pid)
  ) {
    appendQuestionsWorkerLog(
      logPath,
      `Existing worker pid=${currentState.pid} detected. Current pid=${process.pid} exits.`
    );
    app.quit();
    return;
  }

  const runtime = createQuestionsWorkerRuntime({
    readSettings: () => readCurrentUserSettings(),
    readApiKey: () => readEncryptedIdoSellApiKey(),
    statePath,
    logPath,
    probeQuestions: ({ settings, apiKey, previousState }) =>
      fetchIdoSellProductQuestionsProbe({
        settings,
        apiKey,
        previousState,
      }),
    notify: ({ title, body }) => {
      if (Notification?.isSupported?.()) {
        const notification = new Notification({
          title,
          body,
          silent: false,
        });
        notification.show();
      }
    },
    onExitRequested: () => {
      setTimeout(() => app.quit(), 200);
    },
  });

  process.on("exit", () => {
    runtime.stop("Worker process exiting.");
  });
  process.on("SIGTERM", () => {
    runtime.stop("Worker process received SIGTERM.");
    process.exit(0);
  });
  process.on("SIGINT", () => {
    runtime.stop("Worker process received SIGINT.");
    process.exit(0);
  });

  await runtime.start();
}

function normalizeExternalBaseUrl(input) {
  const raw = String(input || "").trim();
  if (!raw) return "";

  const withProtocol = /^[a-z]+:\/\//i.test(raw) ? raw : `https://${raw}`;
  const url = new URL(withProtocol);
  return url.origin;
}

function validateIdoSellBaseUrl(input) {
  const normalized = normalizeExternalBaseUrl(input);
  if (!normalized) return { ok: false, message: "Podaj Base URL do panelu IdoSell." };

  let url;
  try {
    url = new URL(normalized);
  } catch {
    return { ok: false, message: "Base URL IdoSell jest nieprawidłowy." };
  }

  if (url.protocol !== "https:") {
    return { ok: false, message: "Połączenie z IdoSell musi używać HTTPS." };
  }

  return { ok: true, normalizedBaseUrl: url.origin };
}

async function fetchJsonWithTimeout(url, options = {}, timeoutMs = 10000) {
  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(), timeoutMs);

  try {
    const response = await fetch(url, {
      ...options,
      signal: controller.signal,
    });
    const text = await response.text();
    let json = null;
    try {
      json = text ? JSON.parse(text) : null;
    } catch {}

    return { response, text, json };
  } finally {
    clearTimeout(timeoutId);
  }
}

function buildMfGovSearchUrl(nip, date) {
  const normalizedNip = normalizeNip(nip);
  const d = String(date || todayYMD()).trim();
  const url = new URL(`https://wl-api.mf.gov.pl/api/search/nip/${normalizedNip}`);
  url.searchParams.set("date", d);
  return url.toString();
}

function pickIdoSellDocCandidates(baseUrl) {
  return ["7", "6"].map((version) => ({
    version,
    url: new URL(`/api/doc/admin/v${version}/json`, baseUrl).toString(),
  }));
}

function hasRequiredNonPathParams(parameters = []) {
  return parameters.some((param) => {
    if (!param || !param.required) return false;
    return String(param.in || "").toLowerCase() !== "path";
  });
}

function buildServerCandidates(spec, baseUrl) {
  const base = normalizeExternalBaseUrl(baseUrl);
  const origin = new URL(base).origin;
  const rawServers = Array.isArray(spec?.servers) ? spec.servers : [];
  const servers = rawServers
    .map((server) => String(server?.url || "").trim())
    .filter(Boolean)
    .map((url) => {
      try {
        return new URL(url, base).toString();
      } catch {
        return null;
      }
    })
    .filter(Boolean);

  const fallbackServers = [
    `${origin}/api/admin/v7/`,
    `${origin}/api/admin/v6/`,
    `${base}/`,
  ];

  return Array.from(new Set([...servers, ...fallbackServers]));
}

function buildOperationUrl(serverBase, pathKey, baseUrl) {
  const trimmedPath = String(pathKey || "").trim();
  if (!trimmedPath) return null;

  try {
    if (/^https?:\/\//i.test(trimmedPath)) return trimmedPath;
    if (trimmedPath.startsWith("/api/")) return new URL(trimmedPath, baseUrl).toString();

    const normalizedServer = String(serverBase || "").trim() || `${normalizeExternalBaseUrl(baseUrl)}/`;
    const base = normalizedServer.endsWith("/") ? normalizedServer : `${normalizedServer}/`;
    return new URL(trimmedPath.replace(/^\/+/, ""), base).toString();
  } catch {
    return null;
  }
}

function pickIdoSellTestOperations(spec, baseUrl) {
  const paths = spec?.paths && typeof spec.paths === "object" ? Object.entries(spec.paths) : [];
  const serverCandidates = buildServerCandidates(spec, baseUrl);
  const picks = [];

  for (const [pathKey, pathConfig] of paths) {
    const getOp = pathConfig?.get;
    if (!getOp || pathKey.includes("{")) continue;

    const allParams = [
      ...(Array.isArray(pathConfig?.parameters) ? pathConfig.parameters : []),
      ...(Array.isArray(getOp?.parameters) ? getOp.parameters : []),
    ];

    if (hasRequiredNonPathParams(allParams)) continue;

    for (const serverBase of serverCandidates) {
      const url = buildOperationUrl(serverBase, pathKey, baseUrl);
      if (!url) continue;
      picks.push({
        path: pathKey,
        url,
        summary: getOp.summary || getOp.operationId || "",
      });
    }
  }

  return picks.slice(0, 8);
}

async function testIdoSellConnection({ baseUrl, apiKey }) {
  const baseUrlCheck = validateIdoSellBaseUrl(baseUrl);
  if (!baseUrlCheck.ok) {
    return { ok: false, message: baseUrlCheck.message };
  }

  const normalizedBaseUrl = baseUrlCheck.normalizedBaseUrl;
  const key = String(apiKey || "").trim() || readEncryptedIdoSellApiKey();

  if (!key) {
    return { ok: false, message: "Podaj klucz Admin API." };
  }

  let docSpec = null;
  let docVersion = "";
  let docUrl = "";

  for (const candidate of pickIdoSellDocCandidates(normalizedBaseUrl)) {
    try {
      const { response, json } = await fetchJsonWithTimeout(candidate.url, {
        headers: { Accept: "application/json" },
      });

      if (!response.ok || !json?.paths) continue;

      docSpec = json;
      docVersion = candidate.version;
      docUrl = candidate.url;
      break;
    } catch {}
  }

  if (!docSpec) {
    return {
      ok: false,
      message: "Nie udało się pobrać dokumentacji Admin API z podanego Base URL.",
      baseUrl: normalizedBaseUrl,
    };
  }

  const operations = pickIdoSellTestOperations(docSpec, normalizedBaseUrl);
  if (!operations.length) {
    return {
      ok: false,
      message: "Nie znaleziono prostego endpointu GET do testu połączenia w OpenAPI IdoSell.",
      baseUrl: normalizedBaseUrl,
      version: docVersion,
      docUrl,
    };
  }

  const authHeaders = {
    Accept: "application/json",
    "X-API-KEY": key,
  };

  let lastFailure = null;
  for (const operation of operations) {
    try {
      const { response, text, json } = await fetchJsonWithTimeout(operation.url, {
        headers: authHeaders,
      });

      if (response.ok) {
        return {
          ok: true,
          message: `Połączenie z IdoSell działa. Zweryfikowano klucz przez ${operation.path}.`,
          baseUrl: normalizedBaseUrl,
          version: docVersion,
          endpoint: operation.path,
          endpointUrl: operation.url,
          status: response.status,
          docUrl,
          responseHint: json?.message || json?.status || text?.slice(0, 160) || "",
        };
      }

      if (response.status === 401 || response.status === 403) {
        return {
          ok: false,
          message: "IdoSell odrzucił klucz API. Sprawdź X-API-KEY i jego uprawnienia.",
          baseUrl: normalizedBaseUrl,
          version: docVersion,
          endpoint: operation.path,
          endpointUrl: operation.url,
          status: response.status,
          docUrl,
        };
      }

      lastFailure = {
        ok: false,
        message: `API odpowiedziało statusem ${response.status} podczas testu ${operation.path}.`,
        baseUrl: normalizedBaseUrl,
        version: docVersion,
        endpoint: operation.path,
        endpointUrl: operation.url,
        status: response.status,
        docUrl,
      };
    } catch (error) {
      lastFailure = {
        ok: false,
        message: `Nie udało się połączyć z ${operation.path}: ${String(error?.message || error)}`,
        baseUrl: normalizedBaseUrl,
        version: docVersion,
        endpoint: operation.path,
        endpointUrl: operation.url,
        docUrl,
      };
    }
  }

  return lastFailure || {
    ok: false,
    message: "Nie udało się zweryfikować połączenia z IdoSell.",
    baseUrl: normalizedBaseUrl,
    version: docVersion,
    docUrl,
  };
}

async function loadIdoSellOpenApi(baseUrl) {
  const normalizedBaseUrl = normalizeExternalBaseUrl(baseUrl);
  const cached = idosellOpenApiCache.get(normalizedBaseUrl);
  if (cached?.spec) return cached;

  for (const candidate of pickIdoSellDocCandidates(normalizedBaseUrl)) {
    try {
      const { response, json } = await fetchJsonWithTimeout(candidate.url, {
        headers: { Accept: "application/json" },
      });

      if (!response.ok || !json?.paths) continue;

      const next = {
        baseUrl: normalizedBaseUrl,
        version: candidate.version,
        docUrl: candidate.url,
        spec: json,
      };
      idosellOpenApiCache.set(normalizedBaseUrl, next);
      return next;
    } catch {}
  }

  return null;
}

function buildIdoSellAdminUrl(baseUrl, endpoint) {
  const normalizedBaseUrl = normalizeExternalBaseUrl(baseUrl);
  return new URL(`/api/admin/v7/${String(endpoint || "").replace(/^\/+/, "")}`, normalizedBaseUrl).toString();
}

function buildIdoSellAdminVersionedUrls(baseUrl, endpoint, versions = ["v8", "v7", "v6"]) {
  const normalizedBaseUrl = normalizeExternalBaseUrl(baseUrl);
  const cleanEndpoint = String(endpoint || "").replace(/^\/+/, "");
  return Array.from(
    new Set(
      versions.map((version) =>
        new URL(`/api/admin/${version}/${cleanEndpoint}`, normalizedBaseUrl).toString()
      )
    )
  );
}

function buildIdoSellQuestionsUrls(baseUrl) {
  const normalizedBaseUrl = normalizeExternalBaseUrl(baseUrl);
  return Array.from(
    new Set(
      ["v8", "v7", "v6"].map((version) =>
        new URL(`/api/admin/${version}/products/questions`, normalizedBaseUrl).toString()
      )
    )
  );
}

function decodeIdoSellBase64Text(value) {
  const raw = String(value || "").trim();
  if (!raw) return "";

  try {
    return Buffer.from(raw, "base64")
      .toString("utf8")
      .replace(/\s+/g, " ")
      .trim();
  } catch {
    return raw;
  }
}

function parseIdoSellDateToTimestamp(value) {
  const raw = String(value || "").trim();
  if (!raw) return 0;

  const direct = Date.parse(raw);
  if (Number.isFinite(direct)) return direct;

  const normalized = raw.replace(" ", "T");
  const parsed = Date.parse(normalized);
  return Number.isFinite(parsed) ? parsed : 0;
}

function normalizeIdoSellQuestionItem(item) {
  const id = Number(item?.id || 0);
  return {
    id: Number.isFinite(id) ? id : 0,
    lang: String(item?.lang || "").trim(),
    author: String(item?.author || "").trim(),
    host: String(item?.host || "").trim(),
    productId: Number(item?.productId || 0) || 0,
    question: decodeIdoSellBase64Text(item?.question),
    answer: decodeIdoSellBase64Text(item?.answer),
    dateAdd: String(item?.dateAdd || "").trim(),
    dateTs: parseIdoSellDateToTimestamp(item?.dateAdd),
    answerDate: String(item?.answerDate || "").trim(),
    answerAuthor: String(item?.answerAuthor || "").trim(),
    visible: String(item?.visible || "").trim(),
    confirmed: String(item?.confirmed || "").trim(),
    priority: Number(item?.priority || 0) || 0,
    shopId: Number(item?.shopId || 0) || 0,
  };
}

function formatIdoSellQuestionLabel(question) {
  if (!question || typeof question !== "object") return "Nowe pytanie klienta";

  const author = String(question.author || "").trim();
  const product = question.productId ? `produkt #${question.productId}` : "produkt";
  const content = String(question.question || "").trim();
  const snippet =
    content.length > 68 ? `${content.slice(0, 65).trimEnd()}...` : content;

  if (author && snippet) return `${author}: ${snippet}`;
  if (snippet) return snippet;
  if (author) return `${author} pyta o ${product}`;
  return `Nowe pytanie o ${product}`;
}

async function fetchIdoSellProductQuestionsProbe({ settings, apiKey, previousState } = {}) {
  const idosell = settings?.integrations?.idosell || {};

  if (idosell.enabled === false) {
    return {
      mode: "paused",
      apiStatus: "idosell_disabled",
      message: "Integracja IdoSell jest wylaczona. Worker czeka na ponowne wlaczenie.",
      items: [],
      cursor: previousState?.lastSeenQuestionId || "",
      totalQuestions: 0,
    };
  }

  const baseUrlCheck = validateIdoSellBaseUrl(idosell?.baseUrl || "");
  if (!baseUrlCheck.ok || !String(apiKey || "").trim()) {
    return {
      mode: "waiting_config",
      apiStatus: "missing_config",
      message: "Brak pelnej konfiguracji IdoSell. Ustaw Base URL i klucz API.",
      items: [],
      cursor: previousState?.lastSeenQuestionId || "",
      totalQuestions: 0,
    };
  }

  const previousSeenId = Number(previousState?.lastSeenQuestionId || 0) || 0;
  const isBootstrap = previousSeenId <= 0;
  const urls = buildIdoSellQuestionsUrls(baseUrlCheck.normalizedBaseUrl);
  let lastFailure = null;

  for (const url of urls) {
    try {
      const { response, json, text } = await callIdoSellJson(url, {
        apiKey,
        timeoutMs: 15000,
      });

      if (!response.ok) {
        if (response.status === 401 || response.status === 403) {
          return {
            mode: "error",
            apiStatus: "auth_error",
            message: "IdoSell odrzucil klucz API dla modulu pytan do produktow.",
            error: `HTTP ${response.status}`,
            endpointUrl: url,
            items: [],
            cursor: previousState?.lastSeenQuestionId || "",
            totalQuestions: 0,
          };
        }

        lastFailure = {
          mode: "error",
          apiStatus: "http_error",
          message: `Pobieranie pytan IdoSell nie powiodlo sie (${response.status}).`,
          error: text?.slice(0, 240) || `HTTP ${response.status}`,
          endpointUrl: url,
          items: [],
          cursor: previousState?.lastSeenQuestionId || "",
          totalQuestions: 0,
        };
        continue;
      }

      const rawResults = Array.isArray(json?.results) ? json.results : [];
      const resultsNumberAll = Number(json?.resultsNumberAll || 0) || rawResults.length;
      const questions = rawResults
        .map(normalizeIdoSellQuestionItem)
        .filter((item) => item.id > 0)
        .sort((a, b) => {
          if (b.id !== a.id) return b.id - a.id;
          return b.dateTs - a.dateTs;
        });
      const sampleQuestionIds = questions.slice(0, 5).map((item) => item.id);

      const maxId = questions.reduce((highest, item) => Math.max(highest, item.id), previousSeenId);
      const cursor = maxId > 0 ? String(maxId) : String(previousState?.lastSeenQuestionId || "");
      const newQuestions = previousSeenId > 0
        ? questions.filter((item) => item.id > previousSeenId)
        : [];
      const unansweredNewQuestions = newQuestions.filter((item) => !item.answerDate && !item.answer);
      const notifyItems = unansweredNewQuestions.length ? unansweredNewQuestions : newQuestions;

      if (isBootstrap) {
        return {
          mode: "running",
          apiStatus: "ok",
          message: questions.length
            ? `Worker zsynchronizowal ${questions.length} pytan z IdoSell. Powiadomienia beda wysylane od kolejnego sprawdzenia.`
            : "Brak pytan w module IdoSell.",
          endpointUrl: url,
          apiVersion: /\/api\/admin\/(v\d+)\//i.exec(url)?.[1] || "",
          resultsNumberAll,
          sampleQuestionIds,
          items: [],
          cursor,
          totalQuestions: resultsNumberAll,
        };
      }

      if (notifyItems.length > 0) {
        const newestQuestion = notifyItems[0];
        return {
          mode: "running",
          apiStatus: "ok",
          message: `Wykryto ${notifyItems.length} nowych pytan w module IdoSell.`,
          notificationTitle:
            notifyItems.length === 1 ? "Nowe pytanie od klienta" : "Nowe pytania od klientow",
          notificationBody:
            notifyItems.length === 1
              ? formatIdoSellQuestionLabel(newestQuestion)
              : `${notifyItems.length} nowych pytan. Ostatnie: ${formatIdoSellQuestionLabel(newestQuestion)}`,
          endpointUrl: url,
          apiVersion: /\/api\/admin\/(v\d+)\//i.exec(url)?.[1] || "",
          resultsNumberAll,
          sampleQuestionIds,
          items: notifyItems,
          cursor,
          totalQuestions: resultsNumberAll,
        };
      }

      return {
        mode: "running",
        apiStatus: "ok",
        message: questions.length
          ? `Brak nowych pytan. W module IdoSell jest ${questions.length} pytan.`
          : "Brak pytan w module IdoSell.",
        endpointUrl: url,
        apiVersion: /\/api\/admin\/(v\d+)\//i.exec(url)?.[1] || "",
        resultsNumberAll,
        sampleQuestionIds,
        items: [],
        cursor,
        totalQuestions: resultsNumberAll,
      };
    } catch (error) {
      lastFailure = {
        mode: "error",
        apiStatus: "network_error",
        message: "Nie udalo sie pobrac pytan z IdoSell.",
        error: String(error?.message || error || "Nieznany blad."),
        endpointUrl: url,
        items: [],
        cursor: previousState?.lastSeenQuestionId || "",
        totalQuestions: 0,
      };
    }
  }

  return (
    lastFailure || {
      mode: "error",
      apiStatus: "unknown_error",
      message: "Nie udalo sie sprawdzic pytan z IdoSell.",
      error: "Brak odpowiedzi z endpointu products/questions.",
      endpointUrl: "",
      items: [],
      cursor: previousState?.lastSeenQuestionId || "",
      totalQuestions: 0,
    }
  );
}

function getIdoSellIntegrationSettings() {
  const settings = migratePlaintextIdoSellApiKey(
    mergeUserSettings(readJsonSafe(getSettingsPath(), defaultUserSettings()), {})
  );
  const idosell = settings?.integrations?.idosell || {};
  const baseUrlCheck = validateIdoSellBaseUrl(idosell?.baseUrl || "");
  return {
    enabled: idosell?.enabled !== false,
    baseUrl: baseUrlCheck.ok ? baseUrlCheck.normalizedBaseUrl : "",
    apiKey: readEncryptedIdoSellApiKey(),
  };
}

async function callIdoSellJson(url, { method = "GET", apiKey, body, timeoutMs } = {}) {
  const options = {
    method,
    headers: {
      Accept: "application/json",
      "X-API-KEY": apiKey,
    },
  };

  if (body !== undefined) {
    options.headers["Content-Type"] = "application/json";
    options.body = JSON.stringify(body);
  }

  return await fetchJsonWithTimeout(url, options, timeoutMs);
}

async function callIdoSellJsonFallback(urls, options = {}) {
  let lastError = null;

  for (const url of Array.isArray(urls) ? urls : []) {
    try {
      const result = await callIdoSellJson(url, options);
      if (result?.response?.ok) {
        return { ...result, url };
      }

      const status = Number(result?.response?.status || 0);
      const message = String(result?.text || "").trim();

      if (status === 401 || status === 403) {
        throw new Error(`IdoSell API odrzucilo autoryzacje (${status}). ${message}`.trim());
      }

      lastError = new Error(
        `IdoSell API odpowiedzialo statusem ${status || "?"} dla ${url}.${message ? ` ${message}` : ""}`
      );
    } catch (error) {
      lastError = error instanceof Error ? error : new Error(String(error || "Nieznany blad IdoSell."));
      if (/autoryzac|401|403/i.test(String(lastError.message || ""))) {
        break;
      }
    }
  }

  throw lastError || new Error("Nie udalo sie polaczyc z IdoSell API.");
}

function extractIdoSellResults(json) {
  if (Array.isArray(json?.Results)) return json.Results;
  if (Array.isArray(json?.results)) return json.results;
  return [];
}

function parseIdoSellApiVersionFromUrl(url) {
  return /\/api\/admin\/(v\d+)\//i.exec(String(url || ""))?.[1] || "";
}

function sanitizeIaiOrderLookupTokens(values = []) {
  return Array.from(
    new Set(
      (Array.isArray(values) ? values : [values])
        .flatMap((value) => String(value || "").split(/[\s,;]+/))
        .map((value) => value.trim())
        .filter(Boolean)
        .filter((value) => /^[A-Za-z0-9._:-]+$/.test(value))
    )
  );
}

function splitIaiOrderLookupTokens(values = []) {
  const tokens = sanitizeIaiOrderLookupTokens(values);
  return {
    orderIds: tokens,
    orderSerialNumbers: tokens
      .filter((value) => /^\d+$/.test(value))
      .map((value) => Number(value))
      .filter((value) => Number.isInteger(value) && value > 0),
  };
}

function appendJoinedSearchParam(url, name, values = []) {
  if (!Array.isArray(values) || values.length === 0) return;
  url.searchParams.set(name, values.join(","));
}

function dedupeIaiOrders(rows = []) {
  const seen = new Set();
  const unique = [];

  for (const row of Array.isArray(rows) ? rows : []) {
    const key = String(row?.orderId || row?.orderSerialNumber || "").trim();
    if (!key || seen.has(key)) continue;
    seen.add(key);
    unique.push(row);
  }

  unique.sort((left, right) => {
    const leftDate =
      Date.parse(String(left?.orderDetails?.orderAddDate || "")) ||
      Date.parse(String(left?.orderAddDate || "")) ||
      0;
    const rightDate =
      Date.parse(String(right?.orderDetails?.orderAddDate || "")) ||
      Date.parse(String(right?.orderAddDate || "")) ||
      0;
    return rightDate - leftDate;
  });

  return unique;
}

async function fetchIaiOrderDetails({ orderIds = [], orderSerialNumbers = [] } = {}) {
  const idosell = getIdoSellIntegrationSettings();
  if (!idosell.enabled) {
    throw new Error("Integracja IdoSell jest wylaczona.");
  }
  if (!idosell.baseUrl || !idosell.apiKey) {
    throw new Error("Brakuje pelnej konfiguracji integracji IdoSell.");
  }

  const cleanOrderIds = sanitizeIaiOrderLookupTokens(orderIds);
  const cleanSerialNumbers = Array.from(
    new Set(
      (Array.isArray(orderSerialNumbers) ? orderSerialNumbers : [])
        .map((value) => Number(value))
        .filter((value) => Number.isInteger(value) && value > 0)
    )
  );

  if (!cleanOrderIds.length && !cleanSerialNumbers.length) {
    return {
      apiVersion: "",
      endpointUrl: "",
      orders: [],
    };
  }

  const endpointBases = buildIdoSellAdminVersionedUrls(idosell.baseUrl, "orders/orders");
  const requestGroups = [];

  if (cleanOrderIds.length) {
    requestGroups.push(
      endpointBases.map((urlString) => {
        const url = new URL(urlString);
        appendJoinedSearchParam(url, "ordersIds", cleanOrderIds);
        return url.toString();
      })
    );
  }

  if (cleanSerialNumbers.length) {
    requestGroups.push(
      endpointBases.map((urlString) => {
        const url = new URL(urlString);
        appendJoinedSearchParam(url, "ordersSerialNumbers", cleanSerialNumbers);
        return url.toString();
      })
    );
  }

  const results = [];
  let lastRequestError = null;
  for (const urls of requestGroups) {
    try {
      results.push(
        await callIdoSellJsonFallback(urls, {
          apiKey: idosell.apiKey,
          timeoutMs: 20000,
        })
      );
    } catch (error) {
      lastRequestError = error;
    }
  }
  if (!results.length && lastRequestError) {
    throw lastRequestError;
  }

  const orders = dedupeIaiOrders(
    results.flatMap((result) => extractIdoSellResults(result.json))
  );
  const primaryResult = results[0] || null;

  return {
    apiVersion: parseIdoSellApiVersionFromUrl(primaryResult?.url || ""),
    endpointUrl: results.map((result) => result.url).filter(Boolean).join(" | "),
    orders,
  };
}

async function searchIaiOrders({ manualLookup = "", resultsLimit = 100 } = {}) {
  const idosell = getIdoSellIntegrationSettings();
  if (!idosell.enabled) {
    throw new Error("Integracja IdoSell jest wylaczona.");
  }
  if (!idosell.baseUrl || !idosell.apiKey) {
    throw new Error("Brakuje pelnej konfiguracji integracji IdoSell.");
  }

  const { orderIds, orderSerialNumbers } = splitIaiOrderLookupTokens(manualLookup);
  if (orderIds.length || orderSerialNumbers.length) {
    const manualResult = await fetchIaiOrderDetails({ orderIds, orderSerialNumbers });
    const orders = manualResult.orders || [];
    return {
      apiVersion: manualResult.apiVersion,
      endpointUrl: manualResult.endpointUrl,
      resultsNumberAll: orders.length,
      resultsNumberPage: orders.length,
      resultsPage: 0,
      resultsLimit: Math.min(100, Math.max(1, Number(resultsLimit) || 100)),
      orders,
      manualLookup: sanitizeIaiOrderLookupTokens(manualLookup),
    };
  }

  const urls = buildIdoSellAdminVersionedUrls(idosell.baseUrl, "orders/orders/search");
  const result = await callIdoSellJsonFallback(urls, {
    method: "POST",
    apiKey: idosell.apiKey,
    timeoutMs: 25000,
    body: {
      params: {
        ordersStatuses: IAI_ORDERS_OPEN_STATUSES,
        resultsPage: 0,
        resultsLimit: Math.min(100, Math.max(1, Number(resultsLimit) || 100)),
        ordersBy: [
          {
            elementName: "order_time",
            sortDirection: "DESC",
          },
        ],
      },
    },
  });

  const orders = dedupeIaiOrders(extractIdoSellResults(result.json));

  return {
    apiVersion: parseIdoSellApiVersionFromUrl(result.url),
    endpointUrl: result.url,
    resultsNumberAll: Number(result?.json?.resultsNumberAll || orders.length) || orders.length,
    resultsNumberPage: Number(result?.json?.resultsNumberPage || orders.length) || orders.length,
    resultsPage: Number(result?.json?.resultsPage || 0) || 0,
    resultsLimit: Number(result?.json?.resultsLimit || resultsLimit) || resultsLimit,
    orders,
    manualLookup: sanitizeIaiOrderLookupTokens(manualLookup),
  };
}

function getOperationParameters(pathConfig, operation) {
  return [
    ...(Array.isArray(pathConfig?.parameters) ? pathConfig.parameters : []),
    ...(Array.isArray(operation?.parameters) ? operation.parameters : []),
  ];
}

function isSearchLikeParamName(name) {
  return /(^|_|-)(nip|tax|vat|tin|search|query|filter)(_|-|$)/i.test(String(name || ""));
}

function isClientLikeText(value) {
  return /(client|customer|contractor|company|buyer|customeraccount|clientaccount|partner|contractahent|kontrahent)/i.test(String(value || ""));
}

function isNipLikeParamName(name) {
  return /(^|_|-)(nip|tax|vat|tin)(_|-|$)/i.test(String(name || ""));
}

function buildSearchRequestUrl(baseUrl, serverBase, pathKey, params, nip) {
  const urlString = buildOperationUrl(serverBase, pathKey, baseUrl);
  if (!urlString) return null;

  const url = new URL(urlString);
  let hasSearchParam = false;

  for (const param of params) {
    if (!param || String(param.in || "").toLowerCase() !== "query") continue;

    const name = String(param.name || "").trim();
    if (!name) continue;

    if (isNipLikeParamName(name)) {
      url.searchParams.set(name, nip);
      hasSearchParam = true;
      continue;
    }

    if (isSearchLikeParamName(name) && isClientLikeText(`${pathKey} ${param.description || ""}`)) {
      url.searchParams.set(name, nip);
      hasSearchParam = true;
      continue;
    }

    if (!param.required) continue;

    if (/^(page|pageNumber|page_no)$/i.test(name)) {
      url.searchParams.set(name, "1");
      continue;
    }
    if (/^(limit|pageSize|perPage|per_page|resultsLimit|size)$/i.test(name)) {
      url.searchParams.set(name, "1");
      continue;
    }
    if (/^(sort|orderBy|order_by)$/i.test(name)) {
      continue;
    }

    return null;
  }

  return hasSearchParam ? url.toString() : null;
}

function scoreIdoSellClientLookup(pathKey, operation, params) {
  const text = [pathKey, operation?.summary, operation?.operationId, operation?.description]
    .filter(Boolean)
    .join(" ");

  let score = 0;
  if (isClientLikeText(text)) score += 20;
  if (/\/(clients|customers|contractors|companies|buyers)\b/i.test(pathKey)) score += 24;

  for (const param of params) {
    if (String(param?.in || "").toLowerCase() !== "query") continue;
    const name = String(param?.name || "");
    if (isNipLikeParamName(name)) score += 30;
    else if (isSearchLikeParamName(name)) score += 8;
  }

  if (!pathKey.includes("{")) score += 4;
  if (/search|list|index|find/i.test(text)) score += 5;
  return score;
}

function pickIdoSellClientLookupRequests(spec, baseUrl, nip) {
  const paths = spec?.paths && typeof spec.paths === "object" ? Object.entries(spec.paths) : [];
  const serverCandidates = buildServerCandidates(spec, baseUrl);
  const picks = [];

  for (const [pathKey, pathConfig] of paths) {
    const getOp = pathConfig?.get;
    if (!getOp) continue;

    const params = getOperationParameters(pathConfig, getOp);
    const score = scoreIdoSellClientLookup(pathKey, getOp, params);
    if (score <= 0) continue;

    for (const serverBase of serverCandidates) {
      const url = buildSearchRequestUrl(baseUrl, serverBase, pathKey, params, nip);
      if (!url) continue;

      picks.push({
        path: pathKey,
        url,
        score,
        summary: getOp.summary || getOp.operationId || "",
      });
    }
  }

  return picks
    .sort((a, b) => b.score - a.score)
    .filter((item, index, arr) => arr.findIndex((x) => x.url === item.url) === index)
    .slice(0, 12);
}

function pickObjectValue(obj, keys) {
  for (const key of keys) {
    if (!Object.prototype.hasOwnProperty.call(obj, key)) continue;
    const value = obj[key];
    if (value === undefined || value === null) continue;
    if (typeof value === "string" && value.trim()) return value.trim();
    if (typeof value === "number" && Number.isFinite(value)) return String(value);
  }
  return "";
}

function hasOwnAny(obj, keys) {
  if (!obj || typeof obj !== "object" || Array.isArray(obj)) return false;
  return keys.some((key) => Object.prototype.hasOwnProperty.call(obj, key));
}

function buildClientAddress(candidate) {
  const directAddress = pickObjectValue(candidate, [
    "address",
    "fullAddress",
    "streetAddress",
    "addressLine1",
    "clientAddress",
  ]);
  if (directAddress) return directAddress;

  const nestedAddress =
    (candidate?.address && typeof candidate.address === "object" && candidate.address) ||
    (candidate?.billingAddress && typeof candidate.billingAddress === "object" && candidate.billingAddress) ||
    (candidate?.mainAddress && typeof candidate.mainAddress === "object" && candidate.mainAddress) ||
    (candidate?.clientAddress && typeof candidate.clientAddress === "object" && candidate.clientAddress) ||
    null;

  const source = nestedAddress || candidate;
  const street = pickObjectValue(source, [
    "street",
    "streetName",
    "street1",
    "line1",
    "address1",
    "clientStreet",
  ]);
  const number = pickObjectValue(source, [
    "houseNumber",
    "buildingNumber",
    "streetNumber",
    "number",
    "streetNo",
  ]);
  const unit = pickObjectValue(source, ["flatNumber", "apartmentNumber", "unitNumber", "flatNo"]);
  const zip = pickObjectValue(source, [
    "zipCode",
    "postalCode",
    "postcode",
    "zip",
    "postCode",
    "clientZipCode",
  ]);
  const city = pickObjectValue(source, ["city", "town", "cityName", "clientCity"]);
  const streetAndNumber = pickObjectValue(source, ["streetAndNumber", "street_with_number"]);

  if (streetAndNumber) {
    const cityLine = [zip, city].filter(Boolean).join(" ").trim();
    return [streetAndNumber, cityLine].filter(Boolean).join(", ").trim();
  }

  const streetLine = [street, number, unit ? `/${unit}` : ""].filter(Boolean).join(" ").trim();
  const cityLine = [zip, city].filter(Boolean).join(" ").trim();
  return [streetLine, cityLine].filter(Boolean).join(", ").trim();
}

function isOrderLikeCandidate(candidate) {
  return hasOwnAny(candidate, [
    "orderId",
    "order_id",
    "orderSerialNumber",
    "orderName",
    "orderStatus",
    "purchaseDate",
    "paymentStatus",
    "deliveryStatus",
    "orderDetails",
    "basket",
    "products",
  ]);
}

function hasClientLikeIdentity(candidate) {
  return hasOwnAny(candidate, [
    "clientId",
    "client_id",
    "clientName",
    "clientCompanyName",
    "clientFirstName",
    "clientLastName",
    "customerName",
    "companyName",
    "contractorName",
    "company",
    "firm",
    "email",
    "emailAddress",
    "phone",
    "phoneNumber",
    "telephone",
    "firstName",
    "lastName",
    "address",
    "billingAddress",
    "mainAddress",
    "deliveryAddress",
  ]);
}

function mapRemoteClientCandidate(candidate, nip, options = {}) {
  if (!candidate || typeof candidate !== "object" || Array.isArray(candidate)) return null;
  if (isOrderLikeCandidate(candidate)) return null;

  const candidateNip = normalizeNip(
    pickObjectValue(candidate, [
      "clientNip",
      "nip",
      "taxIdentificationNumber",
      "taxNumber",
      "taxId",
      "taxID",
      "vatNumber",
      "vatId",
      "companyTaxId",
    ])
  );

  const trustedNip = options?.allowFallbackNip ? normalizeNip(nip) : "";
  const effectiveNip = candidateNip || trustedNip;
  if (!effectiveNip || effectiveNip !== normalizeNip(nip)) return null;
  if (!candidateNip && !hasClientLikeIdentity(candidate)) return null;

  const name = pickObjectValue(candidate, [
    "clientFirm",
    "clientCompanyName",
    "companyName",
    "contractorName",
    "firm",
    "company",
    "name",
  ]);

  const firstName = pickObjectValue(candidate, ["firstName", "firstname", "name1", "clientFirstName"]);
  const lastName = pickObjectValue(candidate, ["lastName", "lastname", "surname", "clientLastName"]);
  const fallbackPersonName = [firstName, lastName].filter(Boolean).join(" ").trim();
  const effectiveName = name || fallbackPersonName;

  const email = pickObjectValue(candidate, [
    "clientEmail",
    "email",
    "emailAddress",
    "mail",
    "email1",
    "email2",
  ]);
  const contact = email;
  const addr = buildClientAddress(candidate);
  if (!effectiveName && !addr && !contact) return null;

  return normalizeClientRecord({
    nip: effectiveNip,
    name: effectiveName,
    addr,
    contact,
    source: "idosell",
  });
}

function findClientIdInPayload(payload, nip) {
  const normalizedNip = normalizeNip(nip);
  const preferredCollections = [
    payload?.clientsResults,
    payload?.results,
    payload?.clients,
    payload?.items,
    payload?.data?.clientsResults,
    payload?.data?.results,
    payload?.data?.clients,
    payload?.data?.items,
  ].filter(Array.isArray);

  for (const collection of preferredCollections) {
    for (const item of collection) {
      if (!item || typeof item !== "object" || Array.isArray(item)) continue;
      if (isOrderLikeCandidate(item)) continue;

      const maybeNip = normalizeNip(
        pickObjectValue(item, [
          "clientNip",
          "nip",
          "taxIdentificationNumber",
          "taxNumber",
          "taxId",
          "taxID",
          "vatNumber",
          "vatId",
          "companyTaxId",
        ])
      );

      if (maybeNip !== normalizedNip) continue;

      const maybeId = pickObjectValue(item, [
        "clientId",
        "client_id",
        "id",
        "clientAccountId",
        "clientAccount_id",
        "customerId",
      ]);
      if (maybeId) return maybeId;
    }
  }

  const visited = new Set();
  const queue = [payload];

  while (queue.length) {
    const current = queue.shift();
    if (!current || typeof current !== "object") continue;
    if (visited.has(current)) continue;
    visited.add(current);

    if (!Array.isArray(current)) {
      const maybeNip = normalizeNip(
        pickObjectValue(current, [
          "nip",
          "taxIdentificationNumber",
          "taxNumber",
          "taxId",
          "taxID",
          "vatNumber",
          "vatId",
        ])
      );

      if (maybeNip === normalizedNip) {
        const maybeId = pickObjectValue(current, [
          "clientId",
          "client_id",
          "id",
          "clientAccountId",
          "clientAccount_id",
          "customerId",
        ]);
        if (maybeId) return maybeId;
      }
    }

    if (Array.isArray(current)) {
      current.forEach((item) => queue.push(item));
      continue;
    }

    Object.values(current).forEach((value) => {
      if (value && typeof value === "object") queue.push(value);
    });
  }

  return "";
}

function findClientCandidateInPayload(payload, nip, options = {}) {
  const preferredCollections = [
    payload?.clientsResults,
    payload?.results,
    payload?.clients,
    payload?.items,
    payload?.data?.clientsResults,
    payload?.data?.results,
    payload?.data?.clients,
    payload?.data?.items,
  ].filter(Array.isArray);

  for (const collection of preferredCollections) {
    for (const item of collection) {
      const mapped = mapRemoteClientCandidate(item, nip, options);
      if (mapped) return mapped;
    }
  }

  const visited = new Set();
  const queue = [payload];

  while (queue.length) {
    const current = queue.shift();
    if (!current || typeof current !== "object") continue;
    if (visited.has(current)) continue;
    visited.add(current);

    const mapped = mapRemoteClientCandidate(current, nip, options);
    if (mapped) return mapped;

    if (Array.isArray(current)) {
      current.forEach((item) => queue.push(item));
      continue;
    }

    Object.values(current).forEach((value) => {
      if (value && typeof value === "object") queue.push(value);
    });
  }

  return null;
}

function describePayloadShape(payload) {
  if (Array.isArray(payload)) return `array(${payload.length})`;
  if (!payload || typeof payload !== "object") return typeof payload;
  const keys = Object.keys(payload).slice(0, 8);
  const resultItem =
    Array.isArray(payload?.clientsResults) && payload.clientsResults.length && payload.clientsResults[0] && typeof payload.clientsResults[0] === "object"
      ? Object.keys(payload.clientsResults[0]).slice(0, 8)
      :
    Array.isArray(payload?.results) && payload.results.length && payload.results[0] && typeof payload.results[0] === "object"
      ? Object.keys(payload.results[0]).slice(0, 8)
      : [];
  const resultLabel = Array.isArray(payload?.clientsResults) ? "clientsResults[0]" : "results[0]";
  const resultHint = resultItem.length ? `; ${resultLabel}: ${resultItem.join(", ")}` : "";
  return keys.length ? `keys: ${keys.join(", ")}${resultHint}` : "object(without enumerable keys)";
}

function mapMfGovSubjectToClient(subject, nip) {
  if (!subject || typeof subject !== "object") return null;

  const normalizedNip = normalizeNip(subject?.nip || nip);
  if (!normalizedNip) return null;

  const representativeCompanyName = Array.isArray(subject?.representatives)
    ? String(subject.representatives.find((item) => String(item?.companyName || "").trim())?.companyName || "").trim()
    : "";
  const partnerCompanyName = Array.isArray(subject?.partners)
    ? String(subject.partners.find((item) => String(item?.companyName || "").trim())?.companyName || "").trim()
    : "";
  const name = String(
    subject?.companyName ||
      representativeCompanyName ||
      partnerCompanyName ||
      subject?.name ||
      ""
  ).trim();
  const addr = String(subject?.workingAddress || subject?.residenceAddress || "").trim();
  if (!name && !addr) return null;

  return normalizeClientRecord({
    nip: normalizedNip,
    name,
    addr,
    contact: "",
    source: "mf",
  });
}

async function fetchClientFromMfGovByNip(nip) {
  const normalizedNip = normalizeNip(nip);
  if (normalizedNip.length !== 10) return null;

  const attempts = [todayYMD()];
  const yesterday = new Date();
  yesterday.setDate(yesterday.getDate() - 1);
  attempts.push(`${yesterday.getFullYear()}-${String(yesterday.getMonth() + 1).padStart(2, "0")}-${String(yesterday.getDate()).padStart(2, "0")}`);

  for (const date of Array.from(new Set(attempts))) {
    try {
      const { response, json } = await fetchJsonWithTimeout(buildMfGovSearchUrl(normalizedNip, date), {
        headers: { Accept: "application/json" },
      });

      if (!response.ok) continue;

      const subject = json?.result?.subject || null;
      const client = mapMfGovSubjectToClient(subject, normalizedNip);
      if (client) return saveClientRecord({ ...client, source: "mf" });
    } catch {}
  }

  return null;
}

function saveClientRecord(input) {
  const next = normalizeClientRecord(input);
  if (!next) return null;
  if (!next.name && !next.addr && !next.contact) return null;

  const db = readClientsDb();
  const prev = db?.byNip?.[next.nip] || null;
  const merged = {
    nip: next.nip,
    name: next.name || prev?.name || "",
    addr: next.addr || prev?.addr || "",
    contact: next.contact || prev?.contact || "",
    updatedAt: next.updatedAt,
    source: input?.source || prev?.source || "local",
  };

  db.byNip = { ...(db.byNip || {}), [merged.nip]: merged };
  writeClientsDb(db);
  return merged;
}

async function fetchClientFromIdoSellByNip(nip) {
  const diagnostics = [];
  const note = (message) => diagnostics.push(String(message || ""));
  const normalizedNip = normalizeNip(nip);
  const nipVariants = buildNipSearchVariants(normalizedNip);
  if (normalizedNip.length !== 10) {
    note(`NIP "${normalizedNip}" nie ma 10 cyfr.`);
    return { client: null, diagnostics };
  }

  const idosell = getIdoSellIntegrationSettings();
  if (!idosell.enabled) {
    note("Integracja IdoSell jest wyłączona.");
  }

  if (idosell.enabled && (!idosell.baseUrl || !idosell.apiKey)) {
    note("Brak skonfigurowanego Base URL albo klucza API IdoSell.");
  }

  if (idosell.enabled && idosell.baseUrl && idosell.apiKey) {
    note(`Start lookupu IdoSell dla NIP ${normalizedNip}.`);

  const clientsGetUrl = buildIdoSellAdminUrl(idosell.baseUrl, "clients/clients");
  const crmSearchUrl = buildIdoSellAdminUrl(idosell.baseUrl, "clients/crm/search");

  const directGetQueryCandidates = nipVariants.flatMap((nipVariant) => [
    { clientNip: nipVariant },
    { nip: nipVariant },
    { taxIdentificationNumber: nipVariant },
    { taxId: nipVariant },
    { vatNumber: nipVariant },
  ]);

  for (const query of directGetQueryCandidates) {
    try {
      const url = new URL(clientsGetUrl);
      Object.entries(query).forEach(([key, value]) => url.searchParams.set(key, value));
      const { response, json } = await callIdoSellJson(url.toString(), {
        apiKey: idosell.apiKey,
      });
      note(`GET clients/clients ${url.search} -> HTTP ${response.status}`);

      if (!response.ok) {
        if (response.status === 401 || response.status === 403) {
          note("IdoSell odrzucił klucz API przy clients/clients.");
          break;
        }
        continue;
      }

      const directClient = findClientCandidateInPayload(json, normalizedNip);
      if (directClient) {
        note("Znaleziono klienta bezpośrednio przez clients/clients.");
        return {
          client: saveClientRecord({ ...directClient, source: "idosell" }),
          diagnostics,
        };
      }
    } catch (error) {
      note(`GET clients/clients zakończone błędem: ${String(error?.message || error)}`);
    }
  }

  const searchBodyCandidates = nipVariants.map((nipVariant) => ({
    params: {
      clientNip: nipVariant,
    },
  }));

  for (const body of searchBodyCandidates) {
    try {
      const { response, json } = await callIdoSellJson(crmSearchUrl, {
        method: "POST",
        apiKey: idosell.apiKey,
        body,
      });
      note(`POST clients/crm/search ${JSON.stringify(body)} -> HTTP ${response.status}`);

      if (!response.ok) {
        if (response.status === 401 || response.status === 403) {
          note("IdoSell odrzucił klucz API przy clients/crm/search.");
          break;
        }
        continue;
      }

      const matchedClient = findClientCandidateInPayload(json, normalizedNip);
      if (matchedClient) {
        note("Znaleziono klienta bezpośrednio w odpowiedzi clients/crm/search.");
        return {
          client: saveClientRecord({ ...matchedClient, source: "idosell" }),
          diagnostics,
        };
      }

      const clientId = findClientIdInPayload(json, normalizedNip);
      if (!clientId) {
        note(`clients/crm/search nie zwrócił klienta ani clientId dla tego NIP (${describePayloadShape(json)}).`);
        continue;
      }

      note(`clients/crm/search zwrócił clientId=${clientId}.`);

      const detailsQueryCandidates = [
        { clientId },
        { client_id: clientId },
        { id: clientId },
      ];

      for (const query of detailsQueryCandidates) {
        try {
          const url = new URL(clientsGetUrl);
          Object.entries(query).forEach(([key, value]) => url.searchParams.set(key, value));
          const details = await callIdoSellJson(url.toString(), {
            apiKey: idosell.apiKey,
          });
          note(`GET clients/clients po ID ${url.search} -> HTTP ${details.response.status}`);

          if (!details.response.ok) continue;

          const clientFromDetails = findClientCandidateInPayload(details.json, normalizedNip, {
            allowFallbackNip: true,
          });
          if (clientFromDetails) {
            note("Znaleziono klienta po dociągnięciu szczegółów clients/clients.");
            return {
              client: saveClientRecord({ ...clientFromDetails, source: "idosell" }),
              diagnostics,
            };
          }

          note(`clients/clients po ID nie dał pełnego mapowania (${describePayloadShape(details.json)}).`);
        } catch (error) {
          note(`GET clients/clients po ID zakończone błędem: ${String(error?.message || error)}`);
        }
      }
    } catch (error) {
      note(`POST clients/crm/search zakończone błędem: ${String(error?.message || error)}`);
    }
  }

  const apiContext = await loadIdoSellOpenApi(idosell.baseUrl);
  if (!apiContext?.spec) {
    note("Nie udało się pobrać OpenAPI IdoSell do fallbacku.");
    note("Pomijam fallback OpenAPI i przechodzę do bazy MF.");
  }

  if (apiContext?.spec) {
  const requests = pickIdoSellClientLookupRequests(apiContext.spec, apiContext.baseUrl, normalizedNip);
  if (!requests.length) {
    note("Fallback OpenAPI nie znalazł sensownych endpointów wyszukiwania klienta.");
    note("Brak sensownych endpointów w OpenAPI, przechodzę do bazy MF.");
  }

  for (const request of requests) {
    try {
      const { response, json } = await fetchJsonWithTimeout(request.url, {
        headers: {
          Accept: "application/json",
          "X-API-KEY": idosell.apiKey,
        },
      });
      note(`Fallback ${request.path} -> HTTP ${response.status}`);

      if (!response.ok) {
        if (response.status === 401 || response.status === 403) {
          note("IdoSell odrzucił klucz API przy fallbacku OpenAPI.");
          break;
        }
        continue;
      }

      const client = findClientCandidateInPayload(json, normalizedNip);
      if (!client) continue;

      note(`Fallback ${request.path} zwrócił klienta.`);
      return {
        client: saveClientRecord({ ...client, source: "idosell" }),
        diagnostics,
      };
    } catch (error) {
      note(`Fallback ${request.path} zakończony błędem: ${String(error?.message || error)}`);
    }
  }
  }
  }

  const mfClient = await fetchClientFromMfGovByNip(normalizedNip);
  if (mfClient) {
    note("Znaleziono klienta w wykazie podatników VAT MF.");
    return {
      client: mfClient,
      diagnostics,
    };
  }

  note("Lookup IdoSell zakończył się bez dopasowania klienta.");
  return { client: null, diagnostics };
}

// ===== Clients persistence (in userData/clients.json) =====
function clientsPath() {
  return path.join(app.getPath("userData"), "clients.json");
}

function readClientsDb() {
  return readJsonSafe(clientsPath(), { byNip: {} });
}

function writeClientsDb(db) {
  writeJsonSafe(clientsPath(), db);
}

function normalizeNip(nip) {
  return String(nip || "").replace(/\D+/g, "");
}

function normalizeSearchText(value) {
  return String(value || "")
    .toLowerCase()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .trim();
}

function collectObjectsDeep(payload, limit = 400) {
  const out = [];
  const queue = [payload];
  const visited = new Set();

  while (queue.length && out.length < limit) {
    const current = queue.shift();
    if (!current || typeof current !== "object") continue;
    if (visited.has(current)) continue;
    visited.add(current);

    if (Array.isArray(current)) {
      current.forEach((item) => queue.push(item));
      continue;
    }

    out.push(current);
    Object.values(current).forEach((value) => {
      if (value && typeof value === "object") queue.push(value);
    });
  }

  return out;
}

function pickFirstValue(source, keys = []) {
  for (const key of keys) {
    const value = source?.[key];
    if (value !== undefined && value !== null && String(value).trim() !== "") {
      return value;
    }
  }
  return "";
}

function toFiniteNumber(value) {
  const normalized = String(value ?? "")
    .replace(/\s+/g, "")
    .replace(",", ".");
  if (!normalized) return null;
  const num = Number(normalized);
  return Number.isFinite(num) ? num : null;
}

function hasAnyPreferredShopPrice(entry) {
  return [
    entry?.productRetailPrice,
    entry?.priceGross,
    entry?.grossPrice,
    entry?.productMinimalPrice,
    entry?.minimalPrice,
    entry?.minimumPrice,
    entry?.productMinimalNetPrice,
    entry?.minimalNetPrice,
    entry?.minimumNetPrice,
    entry?.priceNetMinimal,
    entry?.purchasePriceNet,
    entry?.productPurchasePriceNet,
    entry?.wholesalePriceNet,
  ].some((value) => toFiniteNumber(value) !== null);
}

function pickPreferredShopEntry(entries, requestedCurrency, topLevelCurrency) {
  const normalizedRequestedCurrency = String(requestedCurrency || "").trim().toUpperCase();
  const normalizedTopLevelCurrency = String(topLevelCurrency || "").trim().toUpperCase();

  const withPrice = entries.filter((entry) => hasAnyPreferredShopPrice(entry));
  const byCurrency = (list, currency) =>
    list.find((entry) => String(entry?.currencyId || "").trim().toUpperCase() === currency) || null;

  return (
    (normalizedRequestedCurrency ? byCurrency(withPrice, normalizedRequestedCurrency) : null) ||
    (normalizedRequestedCurrency ? byCurrency(entries, normalizedRequestedCurrency) : null) ||
    (normalizedTopLevelCurrency ? byCurrency(withPrice, normalizedTopLevelCurrency) : null) ||
    (normalizedTopLevelCurrency ? byCurrency(entries, normalizedTopLevelCurrency) : null) ||
    withPrice.find((entry) => Number(entry?.shopId) === 1) ||
    entries.find((entry) => Number(entry?.shopId) === 1) ||
    withPrice[0] ||
    entries[0] ||
    null
  );
}

function collectIdoSellShopPriceEntries(candidate) {
  const arrays = [
    candidate?.productShopsPrices,
    candidate?.productShopPrices,
    candidate?.shopsPrices,
    candidate?.shopPrices,
    candidate?.productPricesByShop,
  ];

  for (const value of arrays) {
    if (Array.isArray(value) && value.length) {
      return value.filter((entry) => entry && typeof entry === "object");
    }
  }

  return [];
}

function mapIdoSellProductCandidate(candidate, preferredCurrency = "PLN") {
  if (!candidate || typeof candidate !== "object") return null;

  const descriptions = Array.isArray(candidate?.productDescriptionsLangData)
    ? candidate.productDescriptionsLangData
    : [];
  const preferredDescription =
    descriptions.find((entry) => String(entry?.langId || "").toLowerCase() === "pol") ||
    descriptions.find((entry) => String(entry?.langId || "").toLowerCase() === "eng") ||
    descriptions.find((entry) => String(entry?.productName || "").trim()) ||
    null;
  const sizeAttributes = Array.isArray(candidate?.productSizesAttributes)
    ? candidate.productSizesAttributes
    : [];
  const preferredSize =
    sizeAttributes.find((entry) => String(entry?.productSizeCodeExternal || "").trim()) ||
    sizeAttributes[0] ||
    null;
  const shopAttributes = Array.isArray(candidate?.productShopsAttributes)
    ? candidate.productShopsAttributes
    : [];
  const shopPriceEntries = collectIdoSellShopPriceEntries(candidate);
  const topLevelCurrency = String(candidate?.currencyId || candidate?.currency || "PLN").trim().toUpperCase();
  const preferredShopPriceEntry = pickPreferredShopEntry(
    shopPriceEntries,
    preferredCurrency,
    topLevelCurrency
  );
  const preferredShopAttributes = pickPreferredShopEntry(
    shopAttributes,
    preferredCurrency,
    topLevelCurrency
  );

  const id = String(
    pickFirstValue(candidate, [
      "productId",
      "product_id",
      "productid",
      "id",
      "productSizeId",
      "productSize_id",
    ])
  ).trim();

  const name = String(
    preferredDescription?.productName ||
      preferredDescription?.productDescription ||
      pickFirstValue(candidate, [
        "productName",
        "name",
        "product_name",
        "productDescription",
        "productLongName",
        "productTitle",
      ])
  ).trim();

  const code = String(
    preferredSize?.productSizeCodeExternal ||
      preferredSize?.productCode ||
      pickFirstValue(candidate, [
        "productCode",
        "code",
        "productSymbol",
        "symbol",
        "productIndex",
        "productSizeCodeExternal",
        "productSku",
        "sku",
        "sizeCodeExternal",
      ])
  ).trim();

  const producerCode = String(
    preferredSize?.productSizeCodeProducer ||
      pickFirstValue(candidate, [
        "producerCode",
        "supplierCode",
        "productProducerCode",
        "codeProducer",
      ])
  ).trim();

  const producer = String(
    pickFirstValue(candidate, [
      "producerName",
      "brandName",
      "brand",
      "vendorName",
      "manufacturerName",
      "responsibleProducerCode",
    ])
  ).trim();

  const priceGross =
    toFiniteNumber(
      preferredShopPriceEntry?.productRetailPrice ??
      preferredShopPriceEntry?.priceGross ??
      preferredShopPriceEntry?.grossPrice
    ) ??
    toFiniteNumber(
      preferredShopAttributes?.productRetailPrice ??
      preferredShopAttributes?.priceGross ??
      preferredShopAttributes?.grossPrice
    ) ??
    toFiniteNumber(
      pickFirstValue(candidate, [
        "productRetailPrice",
        "productPrice",
        "price",
        "priceGross",
        "grossPrice",
        "productPriceGross",
      ])
    ) ??
    toFiniteNumber(candidate?.productPrices?.priceRetailGross) ??
    toFiniteNumber(candidate?.productPriceData?.priceGross);

  const buyMinimalGross =
    toFiniteNumber(
      preferredShopPriceEntry?.productMinimalPrice ??
      preferredShopPriceEntry?.minimalPrice ??
      preferredShopPriceEntry?.minimumPrice
    ) ??
    toFiniteNumber(
      preferredShopAttributes?.productMinimalPrice ??
      preferredShopAttributes?.minimalPrice ??
      preferredShopAttributes?.minimumPrice
    ) ??
    toFiniteNumber(
      preferredSize?.productMinimalPrice ??
      preferredSize?.minimalPrice ??
      preferredSize?.minimumPrice
    ) ??
    toFiniteNumber(
      pickFirstValue(candidate, [
        "productMinimalPrice",
        "minimalPrice",
        "minimumPrice",
      ])
    ) ??
    toFiniteNumber(candidate?.productPrices?.priceMinimalGross) ??
    toFiniteNumber(candidate?.productPriceData?.priceMinimalGross);

  const vatPercent =
    toFiniteNumber(
      preferredShopAttributes?.productVat ??
      preferredShopAttributes?.vat ??
      preferredShopAttributes?.vatRate
    ) ??
    toFiniteNumber(
      pickFirstValue(candidate, [
        "productVat",
        "vat",
        "vatRate",
      ])
    ) ??
    23;
  const vatMultiplier = vatPercent > 0 ? 1 + vatPercent / 100 : 1;

  const buyNet =
    toFiniteNumber(
      preferredShopPriceEntry?.productMinimalNetPrice ??
      preferredShopPriceEntry?.minimalNetPrice ??
      preferredShopPriceEntry?.minimumNetPrice ??
      preferredShopPriceEntry?.priceNetMinimal ??
      preferredShopPriceEntry?.purchasePriceNet ??
      preferredShopPriceEntry?.productPurchasePriceNet ??
      preferredShopPriceEntry?.wholesalePriceNet
    ) ??
    toFiniteNumber(
      preferredShopAttributes?.productMinimalNetPrice ??
      preferredShopAttributes?.minimalNetPrice ??
      preferredShopAttributes?.minimumNetPrice ??
      preferredShopAttributes?.priceNetMinimal ??
      preferredShopAttributes?.purchasePriceNet ??
      preferredShopAttributes?.productPurchasePriceNet ??
      preferredShopAttributes?.wholesalePriceNet
    ) ??
    toFiniteNumber(
      preferredSize?.productMinimalNetPrice ??
      preferredSize?.minimalNetPrice ??
      preferredSize?.minimumNetPrice ??
      preferredSize?.priceNetMinimal ??
      preferredSize?.purchasePriceNet ??
      preferredSize?.productPurchasePriceNet ??
      preferredSize?.wholesalePriceNet
    ) ??
    toFiniteNumber(
      pickFirstValue(candidate, [
        "productMinimalNetPrice",
        "minimalNetPrice",
        "minimumNetPrice",
        "priceNetMinimal",
        "purchasePriceNet",
        "productPurchasePriceNet",
        "wholesalePriceNet",
      ])
    ) ??
    toFiniteNumber(candidate?.productPrices?.priceMinimalNet) ??
    toFiniteNumber(candidate?.productPrices?.priceWholesaleNet) ??
    toFiniteNumber(candidate?.productPriceData?.priceMinimalNet) ??
    toFiniteNumber(candidate?.productPriceData?.priceWholesaleNet) ??
    toFiniteNumber(candidate?.productPriceData?.minimalPriceNet) ??
    (Number.isFinite(buyMinimalGross)
      ? Math.round(((buyMinimalGross / vatMultiplier) + Number.EPSILON) * 100) / 100
      : null);

  const currency = String(
    preferredShopPriceEntry?.currencyId ||
    preferredShopAttributes?.currencyId ||
    pickFirstValue(candidate, [
      "currency",
      "priceCurrency",
      "productPriceCurrency",
      "currencyId",
    ]) || "PLN"
  ).trim().toUpperCase();

  if (!id && !name && !code) return null;

  return {
    id,
    name,
    code,
    producerCode,
    producer,
    priceGross,
    buyNet,
    currency,
  };
}

function scoreIdoSellProductResult(product, query) {
  const q = normalizeSearchText(query);
  if (!q) return 0;

  const id = normalizeSearchText(product?.id);
  const name = normalizeSearchText(product?.name);
  const code = normalizeSearchText(product?.code);
  const producerCode = normalizeSearchText(product?.producerCode);
  const producer = normalizeSearchText(product?.producer);
  const haystack = [id, name, code, producerCode, producer].filter(Boolean).join(" ");

  let score = 0;
  if (id === q) score += 300;
  if (name === q) score += 200;
  if (code === q || producerCode === q) score += 220;
  if (id.startsWith(q)) score += 140;
  if (name.startsWith(q)) score += 120;
  if (code.startsWith(q) || producerCode.startsWith(q)) score += 130;
  if (id.includes(q)) score += 100;
  if (name.includes(q)) score += 70;
  if (code.includes(q) || producerCode.includes(q)) score += 90;
  if (producer.includes(q)) score += 24;

  const qTokens = q.split(/\s+/).filter(Boolean);
  for (const token of qTokens) {
    if (token.length < 2) continue;
    if (name.includes(token)) score += 12;
    if (code.includes(token) || producerCode.includes(token)) score += 16;
    if (producer.includes(token)) score += 6;
  }

  if (haystack.length && !score) {
    const compactQuery = q.replace(/\s+/g, "");
    const compactHaystack = haystack.replace(/\s+/g, "");
    if (compactHaystack.includes(compactQuery)) score += 40;
  }

  return score;
}

function pickIdoSellProductsFromPayload(payload, query, preferredCurrency = "PLN") {
  const mapped = [];
  const seen = new Set();
  const candidates = Array.isArray(payload?.results) ? payload.results : collectObjectsDeep(payload);

  for (const candidate of candidates) {
    const product = mapIdoSellProductCandidate(candidate, preferredCurrency);
    if (!product) continue;

    const key = `${product.id}::${product.code || ""}`;
    if (seen.has(key)) continue;
    seen.add(key);

    const score = scoreIdoSellProductResult(product, query);
    if (score <= 0) continue;
    mapped.push({ ...product, score });
  }

  return mapped
    .sort((a, b) => {
      if (b.score !== a.score) return b.score - a.score;
      return String(a.name || "").localeCompare(String(b.name || ""), "pl");
    })
    .slice(0, 12);
}

async function searchIdoSellProducts(query, preferredCurrency = "PLN") {
  const q = String(query || "").trim();
  const requestedCurrency = "PLN";
  const isProductId = /^\d+$/.test(q);
  if (!isProductId && q.length < 2) {
    return { ok: false, message: "Wpisz ID IdoSell albo co najmniej 2 znaki indeksu.", products: [] };
  }

  const normalizedIndex = q.replace(/\s+/g, "").trim();
  const cacheKey = `${IDOSELL_PRODUCT_SEARCH_CACHE_VERSION}:${requestedCurrency}:${normalizeSearchText(normalizedIndex)}`;
  const cached = idosellProductSearchCache.get(cacheKey);
  if (cached && Date.now() - cached.at < 5 * 60 * 1000) {
    return { ok: true, products: cached.products, cached: true };
  }

  const idosell = getIdoSellIntegrationSettings();
  if (!idosell.enabled) {
    return { ok: false, message: "Integracja IdoSell jest wyłączona.", products: [] };
  }
  if (!idosell.baseUrl || !idosell.apiKey) {
    return { ok: false, message: "Uzupełnij i zapisz ustawienia integracji IdoSell.", products: [] };
  }

  const url = buildIdoSellAdminUrl(idosell.baseUrl, "products/products/search");
  const bodyCandidates = [
    {
      params: {
        productIndexes: [{ productIndex: normalizedIndex }],
      },
    },
  ];

  let lastError = "";
  for (const body of bodyCandidates) {
    try {
      const { response, json } = await callIdoSellJson(url, {
        method: "POST",
        apiKey: idosell.apiKey,
        body,
        timeoutMs: 25000,
      });

      if (!response.ok) {
        if (response.status === 401 || response.status === 403) {
          return { ok: false, message: "IdoSell odrzucił klucz API.", products: [] };
        }
        lastError = `API odpowiedziało statusem ${response.status}.`;
        continue;
      }

      const products = pickIdoSellProductsFromPayload(json, normalizedIndex, requestedCurrency);
      if (!products.length) {
        lastError = "Nie znaleziono produktów dla podanego zapytania.";
        continue;
      }

      idosellProductSearchCache.set(cacheKey, {
        at: Date.now(),
        products,
      });
      return { ok: true, products };
    } catch (error) {
      if (String(error?.name || "") === "AbortError" || /aborted/i.test(String(error?.message || ""))) {
        lastError = "Wyszukiwanie produktu przekroczylo limit czasu IdoSell. Sprobuj ponownie lub sprawdz indeks.";
      } else
      lastError = String(error?.message || error || "Nieznany błąd.");
    }
  }

  return {
    ok: false,
    message: lastError || "Nie udało się wyszukać produktów w IdoSell.",
    products: [],
  };
}

function buildNipSearchVariants(nip) {
  const normalized = normalizeNip(nip);
  if (!normalized) return [];

  const variants = [normalized];
  if (normalized.length === 10) {
    variants.push(`${normalized.slice(0, 3)}-${normalized.slice(3, 6)}-${normalized.slice(6, 8)}-${normalized.slice(8, 10)}`);
  }

  return Array.from(new Set(variants));
}

function normalizeClientRecord(input) {
  const nip = normalizeNip(input?.nip);
  if (!nip) return null;

  return {
    nip,
    name: String(input?.name || "").trim(),
    addr: String(input?.addr || "").trim(),
    contact: String(input?.contact || "").trim(),
    updatedAt: new Date().toISOString(),
  };
}

function canonicalizeOfferItemForVersion(item) {
  const warranty = item?.warranty && typeof item.warranty === "object" ? item.warranty : {};
  return {
    desc: String(item?.desc || "").trim(),
    net: Number(item?.net ?? 0),
    discount: Number(item?.discount ?? 0),
    qty: Math.max(1, parseInt(item?.qty ?? 1, 10) || 1),
    warranty: {
      months: Math.max(0, parseInt(warranty?.months ?? 0, 10) || 0),
      nbd: !!warranty?.nbd,
      lifetime: !!warranty?.lifetime,
    },
  };
}

function didOfferItemsVersionChange(previousItems, nextItems) {
  const prev = Array.isArray(previousItems) ? previousItems.map(canonicalizeOfferItemForVersion) : [];
  const next = Array.isArray(nextItems) ? nextItems.map(canonicalizeOfferItemForVersion) : [];
  return JSON.stringify(prev) !== JSON.stringify(next);
}

function maybeSaveClientFromOffer(payload) {
  const fields = payload?.fields || {};
  return saveClientRecord({
    nip: fields.custNip,
    name: fields.custName,
    addr: fields.custAddr,
    contact: fields.custContact,
    source: "local",
  });
}

function searchClients(query) {
  const q = String(query || "").trim().toLowerCase();
  const db = readClientsDb();
  const rows = Object.values(db?.byNip || {});

  const filtered = !q
    ? rows
    : rows.filter((row) => {
        const nip = String(row?.nip || "").toLowerCase();
        const name = String(row?.name || "").toLowerCase();
        const addr = String(row?.addr || "").toLowerCase();
        const contact = String(row?.contact || "").toLowerCase();
        return nip.includes(q) || name.includes(q) || addr.includes(q) || contact.includes(q);
      });

  return filtered
    .sort((a, b) => String(b?.updatedAt || "").localeCompare(String(a?.updatedAt || "")))
    .slice(0, 12);
}

function deleteClientByNip(nip) {
  const normalized = normalizeNip(nip);
  if (!normalized) return { ok: false, deleted: false };

  const db = readClientsDb();
  if (!db?.byNip?.[normalized]) return { ok: true, deleted: false };

  const next = { ...(db.byNip || {}) };
  delete next[normalized];
  db.byNip = next;
  writeClientsDb(db);
  return { ok: true, deleted: true };
}

function shouldRefreshCachedIdoSellClient(client) {
  if (!client || client.source !== "idosell") return false;
  return !String(client.contact || "").trim();
}

function clearAllOffersData() {
  const dir = offersDir();
  const files = fs.readdirSync(dir).filter((f) => f.endsWith(".json"));
  for (const f of files) {
    fs.unlinkSync(path.join(dir, f));
  }
  writeOffersIndex({ ids: [] });
  return { ok: true, deleted: files.length };
}

// ===== Offers persistence (in userData/offers) =====
function offersDir() {
  const dir = path.join(app.getPath("userData"), "offers");
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

function offersIndexPath() {
  return path.join(offersDir(), "offers-index.json");
}

function sanitizeOfferIds(ids) {
  if (!Array.isArray(ids)) return [];
  return ids.filter((id) => {
    try {
      ensureSafeOfferId(id);
      return true;
    } catch {
      return false;
    }
  });
}

function readOffersIndex() {
  const index = readJsonSafe(offersIndexPath(), { ids: [] });
  return { ids: sanitizeOfferIds(index?.ids) };
}

function writeOffersIndex(index) {
  writeJsonSafe(offersIndexPath(), { ids: sanitizeOfferIds(index?.ids) });
}

function offerFilePath(id) {
  return path.join(offersDir(), `${id}.json`);
}

function isPlainObject(value) {
  return !!value && typeof value === "object" && !Array.isArray(value);
}

function ensureSafeOfferId(id) {
  const value = String(id || "").trim();
  if (!value) throw new Error("Brak identyfikatora oferty.");
  if (!/^[A-Za-z0-9-]+$/.test(value)) {
    throw new Error("Nieprawidłowy identyfikator oferty.");
  }
  return value;
}

function resolveOfferFilePath(id) {
  const safeId = ensureSafeOfferId(id);
  const baseDir = offersDir();
  const resolved = path.resolve(baseDir, `${safeId}.json`);
  const relative = path.relative(baseDir, resolved);

  if (relative.startsWith("..") || path.isAbsolute(relative)) {
    throw new Error("Ścieżka oferty wykracza poza katalog danych.");
  }

  return resolved;
}

function sanitizeSettingsPatch(patch) {
  if (!isPlainObject(patch)) throw new Error("Nieprawidłowe ustawienia.");

  const next = {};

  if (Object.prototype.hasOwnProperty.call(patch, "initials")) {
    next.initials = String(patch.initials || "").trim().toUpperCase();
  }

  if (isPlainObject(patch.offerSeq)) {
    next.offerSeq = { ...patch.offerSeq };
  }

  if (isPlainObject(patch.profile)) {
    next.profile = {
      fullName: String(patch.profile.fullName || "").trim(),
      email: String(patch.profile.email || "").trim(),
      phone: String(patch.profile.phone || "").trim(),
      initials: String(patch.profile.initials || "").trim().toUpperCase(),
    };
  }

  if (isPlainObject(patch.docDefaults)) {
    next.docDefaults = {
      offerCcy: String(patch.docDefaults.offerCcy || "").trim().toUpperCase(),
      lang: String(patch.docDefaults.lang || "").trim().toLowerCase(),
      vatCode: String(patch.docDefaults.vatCode || "").trim(),
    };
  }

  if (isPlainObject(patch.modulePrefs)) {
    next.modulePrefs = {};

    if (isPlainObject(patch.modulePrefs.visibility)) {
      next.modulePrefs.visibility = {};
      for (const key of ["pmReport", "iaiOrders", "invoicesDe"]) {
        if (typeof patch.modulePrefs.visibility[key] === "boolean") {
          next.modulePrefs.visibility[key] = patch.modulePrefs.visibility[key];
        }
      }
    }

    if (isPlainObject(patch.modulePrefs.iaiOrders)) {
      next.modulePrefs.iaiOrders = {};
      if (isPlainObject(patch.modulePrefs.iaiOrders.documentDrafts)) {
        const documentDrafts = Object.create(null);
        const fields = ["number","date","deliveryDate","expectedDate","dueDate","reference","recipient","address","contact","servicePeriod","payment","notes","shippingNet","shippingVat"];
        for (const [token, documents] of Object.entries(patch.modulePrefs.iaiOrders.documentDrafts)) {
          if (!token || !isPlainObject(documents)) continue;
          documentDrafts[token] = {};
          for (const type of ["wz","invoice","confirmation"]) {
            if (!isPlainObject(documents[type])) continue;
            documentDrafts[token][type] = Object.fromEntries(fields.filter((key) => Object.prototype.hasOwnProperty.call(documents[type],key))
              .map((key) => [key,String(documents[type][key] ?? "").slice(0,5000)]));
          }
        }
        next.modulePrefs.iaiOrders.documentDrafts = documentDrafts;
      }

      if (Object.prototype.hasOwnProperty.call(patch.modulePrefs.iaiOrders, "lang")) {
        next.modulePrefs.iaiOrders.lang = String(patch.modulePrefs.iaiOrders.lang || "").trim().toLowerCase();
      }

      if (isPlainObject(patch.modulePrefs.iaiOrders.orderItemSerials)) {
        const orderItemSerials = {};
        for (const [orderToken, rawItems] of Object.entries(patch.modulePrefs.iaiOrders.orderItemSerials)) {
          const normalizedOrderToken = String(orderToken || "").trim();
          if (!normalizedOrderToken || !isPlainObject(rawItems)) continue;

          const normalizedItems = {};
          for (const [itemKey, rawSerials] of Object.entries(rawItems)) {
            const normalizedItemKey = String(itemKey || "").trim();
            if (!normalizedItemKey) continue;

            const serials = Array.isArray(rawSerials)
              ? rawSerials
              : typeof rawSerials === "string"
                ? [rawSerials]
                : [];

            const normalizedSerials = serials
              .map((entry) => String(entry || "").trim())
              .filter(Boolean)
              .slice(0, 200);

            if (normalizedSerials.length) {
              normalizedItems[normalizedItemKey] = normalizedSerials;
            }
          }

          if (Object.keys(normalizedItems).length) {
            orderItemSerials[normalizedOrderToken] = normalizedItems;
          }
        }

        next.modulePrefs.iaiOrders.orderItemSerials = orderItemSerials;
      }
    }
  }

  if (isPlainObject(patch.integrations)) {
    next.integrations = {};
    if (isPlainObject(patch.integrations.idosell)) {
      next.integrations.idosell = {};

      if (Object.prototype.hasOwnProperty.call(patch.integrations.idosell, "enabled")) {
        next.integrations.idosell.enabled = patch.integrations.idosell.enabled !== false;
      }

      if (Object.prototype.hasOwnProperty.call(patch.integrations.idosell, "baseUrl")) {
        const rawBaseUrl = String(patch.integrations.idosell.baseUrl || "").trim();
        const validatedBaseUrl = rawBaseUrl
          ? validateIdoSellBaseUrl(rawBaseUrl)
          : { ok: true, normalizedBaseUrl: "" };
        if (!validatedBaseUrl.ok) {
          throw new Error(validatedBaseUrl.message);
        }
        next.integrations.idosell.baseUrl = validatedBaseUrl.normalizedBaseUrl || "";
      }

      if (isPlainObject(patch.integrations.idosell.customerQuestions)) {
        next.integrations.idosell.customerQuestions = normalizeQuestionsWorkerSettingsForApp(
          patch.integrations.idosell.customerQuestions
        );
      }
      if (Object.prototype.hasOwnProperty.call(patch.integrations.idosell, "apiKey")) {
        next.integrations.idosell.apiKey = String(patch.integrations.idosell.apiKey || "").trim();
      }
    }
  }

  return next;
}

function makeId() {
  return `${Date.now()}-${Math.random().toString(16).slice(2)}`;
}

function pad2(x) {
  return String(x).padStart(2, "0");
}

function buildOfferNo(seq, initials) {
  const now = new Date();
  const y = now.getFullYear();
  const m = pad2(now.getMonth() + 1);
  const lp = pad2(Math.max(1, seq));
  return `${lp}/${initials}/${m}/${y}`;
}

/**
 * Compute next offer sequence number for given initials and year/month (1-12)
 * using "smallest missing positive integer" among existing offers.
 */
function computeNextSeqFromOffers(initials, year, month) {
  const y = String(year);
  const m = pad2(month);
  const ini = String(initials || "XX").trim().toUpperCase() || "XX";

  const used = new Set();
  const dir = offersDir();
  const files = fs.readdirSync(dir).filter((f) => f.endsWith(".json"));

  for (const f of files) {
    const p = path.join(dir, f);
    const payload = readJsonSafe(p, null);
    const no = payload?.meta?.offerNo || payload?.offerNo || "";
    const m2 = String(no).match(/^0?(\d+)\/([A-Z0-9]{2,5})\/(\d{2})\/(\d{4})$/);
    if (!m2) continue;

    const seq = parseInt(m2[1], 10);
    const iniNo = m2[2];
    const mm = m2[3];
    const yy = m2[4];

    if (yy === y && mm === m && iniNo === ini && Number.isFinite(seq) && seq > 0) {
      used.add(seq);
    }
  }

  let next = 1;
  while (used.has(next)) next += 1;
  return next;
}

/** ===== Offer meta normalization (NEW) =====
 *  Zapewnia, że meta zawsze ma podstawowe ustawienia dokumentu
 *  (waluta oferty / język / VAT code), nawet jeśli renderer ich nie dośle.
 */
function normalizeOfferMeta(meta, fallbackMeta) {
  const m = { ...(fallbackMeta || {}), ...(meta || {}) };

  // defaults (ważne dla wstecznej kompatybilności starych ofert)
  if (!m.offerCcy) m.offerCcy = "PLN"; // PLN | EUR | USD
  if (!m.lang) m.lang = "pl"; // pl | en | de | hu
  if (!m.vatCode) m.vatCode = "23"; // "23" | "19" | "27" | "0_wdt" | "0_ex" | etc.
  if (!m.lastItemsEditedAt) m.lastItemsEditedAt = m.updatedAt || m.createdAt || new Date().toISOString();

  // ustandaryzuj format
  m.offerCcy = String(m.offerCcy).toUpperCase();
  m.lang = String(m.lang).toLowerCase();

  return m;
}

app.whenReady().then(async () => {
  if (isQuestionsWorkerProcess()) {
    await runQuestionsWorkerProcess();
    return;
  }

  splashClosed = false;
  createSplash();
  createWindow();

  initAutoUpdater(win);
  syncQuestionsWorkerLifecycle(readCurrentUserSettings(), "app-start");
});

app.on("window-all-closed", () => {
  if (process.platform !== "darwin") app.quit();
});

app.on("before-quit", () => {
  appIsQuitting = true;
});

// ===== IPC: user settings =====
ipcMain.handle("settings:get", async () => {
  const settings = readCurrentUserSettings();
  return sanitizeSettingsForRenderer(settings);
});

ipcMain.handle("settings:set", async (_evt, patch) => {
  const p = getSettingsPath();
  const current = migratePlaintextIdoSellApiKey(
    mergeUserSettings(readJsonSafe(p, defaultUserSettings()), {})
  );
  const safePatch = sanitizeSettingsPatch(patch || {});

  const nextPatch = {
    ...safePatch,
    integrations: safePatch?.integrations
      ? {
          ...(safePatch.integrations || {}),
          idosell: safePatch?.integrations?.idosell
            ? { ...(safePatch.integrations.idosell || {}) }
            : safePatch.integrations?.idosell,
        }
      : safePatch?.integrations,
  };
    // ✅ merge docDefaults (jeśli renderer zacznie to zapisywać)

  if (safePatch?.integrations?.idosell && Object.prototype.hasOwnProperty.call(safePatch.integrations.idosell, "apiKey")) {
    const incomingApiKey = String(safePatch.integrations.idosell.apiKey || "").trim();
    if (incomingApiKey) {
      persistEncryptedIdoSellApiKey(incomingApiKey);
    }
    delete nextPatch.integrations.idosell.apiKey;
  }

  const next = mergeUserSettings(current, nextPatch);
  if (next?.integrations?.idosell && Object.prototype.hasOwnProperty.call(next.integrations.idosell, "apiKey")) {
    delete next.integrations.idosell.apiKey;
  }

  writeJsonSafe(p, next);
  syncQuestionsWorkerLifecycle(next, "settings-save");
  return sanitizeSettingsForRenderer(next);
});

ipcMain.handle("settings:resetCounter", async () => {
  const p = getSettingsPath();
  const current = readJsonSafe(p, defaultUserSettings());

  const next = {
    ...current,
    offerSeq: {},
  };

  writeJsonSafe(p, next);
  return next;
});

ipcMain.handle("settings:clearAllData", async () => {
  deleteFileIfExists(getSettingsPath());
  deleteFileIfExists(clientsPath());
  deleteFileIfExists(idosellApiKeyPath());
  syncQuestionsWorkerAutoStart(defaultUserSettings());
  stopQuestionsWorkerProcess("Worker zatrzymany po wyczyszczeniu danych aplikacji.");
  return sanitizeSettingsForRenderer(defaultUserSettings());
});

ipcMain.handle("settings:testIdoSellConnection", async (_evt, payload) => {
  if (!isPlainObject(payload || {})) throw new Error("Nieprawidłowe dane testu połączenia.");
  return await testIdoSellConnection(payload || {});
});

ipcMain.handle("idosellQuestionsWorker:getStatus", async () => {
  return readQuestionsWorkerStatus();
});

ipcMain.handle("idosellQuestionsWorker:start", async () => {
  if (!IDOSELL_CUSTOMER_QUESTIONS_FEATURE_ENABLED) {
    stopQuestionsWorkerProcess("Modul pytan od klientow jest zaparkowany.");
    return readQuestionsWorkerStatus();
  }

  const settings = readCurrentUserSettings();
  const workerSettings = getQuestionsWorkerSettings(settings);

  if (!workerSettings.enabled) {
    const next = mergeUserSettings(settings, {
      integrations: {
        idosell: {
          customerQuestions: {
            ...workerSettings,
            enabled: true,
          },
        },
      },
    });
    writeJsonSafe(getSettingsPath(), next);
    syncQuestionsWorkerLifecycle(next, "manual-start");
    return readQuestionsWorkerStatus();
  }

  return restartQuestionsWorkerProcess("manual-start");
});

ipcMain.handle("idosellQuestionsWorker:stop", async () => {
  return stopQuestionsWorkerProcess("Worker zatrzymany recznie.");
});

ipcMain.handle("idosellQuestionsWorker:restart", async () => {
  if (!IDOSELL_CUSTOMER_QUESTIONS_FEATURE_ENABLED) {
    stopQuestionsWorkerProcess("Modul pytan od klientow jest zaparkowany.");
    return readQuestionsWorkerStatus();
  }
  return restartQuestionsWorkerProcess("manual-restart");
});

// ===== IPC: clients =====
ipcMain.handle("clients:suggest", async (_evt, query) => {
  return searchClients(String(query || ""));
});

ipcMain.handle("clients:getByNip", async (_evt, nip) => {
  const normalized = normalizeNip(String(nip || ""));
  if (!normalized) return null;

  const db = readClientsDb();
  const localClient = db?.byNip?.[normalized] || null;
  if (localClient && !shouldRefreshCachedIdoSellClient(localClient)) return localClient;

  const lookup = await fetchClientFromIdoSellByNip(normalized);
  return lookup?.client || localClient || null;
});

ipcMain.handle("clients:lookupByNip", async (_evt, nip) => {
  const normalized = normalizeNip(String(nip || ""));
  if (!normalized) return { client: null, diagnostics: ["Brak NIP do wyszukania."] };

  const db = readClientsDb();
  const localClient = db?.byNip?.[normalized] || null;
  if (localClient && !shouldRefreshCachedIdoSellClient(localClient)) {
    return {
      client: localClient,
      diagnostics: ["Klient znaleziony w lokalnej bazie aplikacji."],
    };
  }

  const lookup = await fetchClientFromIdoSellByNip(normalized);
  if (lookup?.client) return lookup;
  if (localClient) {
    return {
      client: localClient,
      diagnostics: [
        "Klient znaleziony w lokalnej bazie aplikacji.",
        "Rekord lokalny nie miał pełnego kontaktu, ale odświeżenie z IdoSell nie zwróciło lepszych danych.",
      ],
    };
  }

  return lookup;
});

ipcMain.handle("clients:deleteByNip", async (_evt, nip) => {
  return deleteClientByNip(String(nip || ""));
});

ipcMain.handle("idosell:searchProducts", async (_evt, payload) => {
  const query = typeof payload === "object" && payload !== null ? payload.query : payload;
  const preferredCurrency =
    typeof payload === "object" && payload !== null ? payload.preferredCurrency : "PLN";
  return await searchIdoSellProducts(String(query || ""), String(preferredCurrency || "PLN"));
});

ipcMain.handle("idosell:ordersList", async (_evt, payload) => {
  const manualLookup =
    typeof payload === "object" && payload !== null ? payload.manualLookup : "";
  const resultsLimit =
    typeof payload === "object" && payload !== null ? payload.resultsLimit : 100;
  return await searchIaiOrders({
    manualLookup: String(manualLookup || ""),
    resultsLimit,
  });
});

// BEGIN document product languages
const productTextLookup = require("./background/idosellProductTexts").createProductTextLookup({
  settings:getIdoSellIntegrationSettings, url:buildIdoSellAdminUrl, request:callIdoSellJson,
});
ipcMain.handle("idosell:productTexts", (_event,payload) => productTextLookup(payload));
// END document product languages

ipcMain.handle("idosell:orderGet", async (_evt, payload) => {
  const manualLookup =
    typeof payload === "object" && payload !== null
      ? payload.manualLookup ?? payload.orderId ?? payload.orderSerialNumber ?? ""
      : payload;
  const { orderIds, orderSerialNumbers } = splitIaiOrderLookupTokens(manualLookup);
  return await fetchIaiOrderDetails({ orderIds, orderSerialNumbers });
});

// ===== IPC: offers CRUD =====
ipcMain.handle("offers:list", async () => {
  const idx = readOffersIndex();
  const list = [];
  for (const id of idx.ids || []) {
    let p = null;
    try {
      p = resolveOfferFilePath(id);
    } catch {
      continue;
    }
    if (!fs.existsSync(p)) continue;
    const payload = readJsonSafe(p, null);
    if (!payload) continue;
    list.push({
      id,
      offerNo: payload?.meta?.offerNo || payload?.offerNo || "—",
      client: payload?.fields?.custName || payload?.meta?.client || "",
      createdAt: payload?.meta?.createdAt || "",
      updatedAt: payload?.meta?.updatedAt || payload?.meta?.createdAt || "",
    });
  }
  return list;
});

ipcMain.handle("offers:getLast", async () => {
  const idx = readOffersIndex();
  return Array.isArray(idx.ids) && idx.ids[0] ? idx.ids[0] : null;
});

ipcMain.handle("offers:open", async (_evt, id) => {
  const p = resolveOfferFilePath(id);
  if (!fs.existsSync(p)) throw new Error("Oferta nie istnieje");
  const payload = readJsonSafe(p, null);

  // ✅ w razie starych ofert: dopnij brakujące meta ustawienia
  if (payload && payload.meta) payload.meta = normalizeOfferMeta(payload.meta, null);

  return payload;
});

async function createFreshOfferPayload() {
  const settings = readJsonSafe(getSettingsPath(), {
    ...defaultUserSettings(),
    initials: "XX",
  });

  const initials = (settings?.profile?.initials || settings?.initials || "XX")
    .trim()
    .toUpperCase() || "XX";

  const now = new Date();
  const year = now.getFullYear();
  const month = now.getMonth() + 1;

  const nextSeq = computeNextSeqFromOffers(initials, year, month);
  const offerNo = buildOfferNo(nextSeq, initials);

  settings.initials = initials;
  writeJsonSafe(getSettingsPath(), settings);

  const id = makeId();

  // ✅ doc defaults z user-settings.json (fallback na stałe wartości)
  const dd = settings?.docDefaults || {};
  const payload = {
    id,
    meta: normalizeOfferMeta(
      {
        offerNo,
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
        lastItemsEditedAt: new Date().toISOString(),

        offerCcy: dd.offerCcy || "PLN",
        lang: dd.lang || "pl",
        vatCode: dd.vatCode || "23",
      },
      null
    ),
    fields: {
      offerDate: todayYMD(),
      hideOfferDatePdf: false,
      pdfTemplate: "classic",
      showDiscountColumnPdf: true,
      isEstimate: false,
      paymentMethod: "invoice",
      invoiceDays: 14,
      shippingNet: 0,
    },
    items: [],
    totals: null,
  };

  writeJsonSafe(resolveOfferFilePath(id), payload);

  const idx = readOffersIndex();
  const ids = Array.isArray(idx.ids) ? idx.ids : [];
  if (!ids.includes(id)) ids.unshift(id);
  writeOffersIndex({ ids });

  return payload;
}

ipcMain.handle("offers:new", async () => {
  return await createFreshOfferPayload();
});

ipcMain.handle("offers:save", async (_evt, payload) => {
  if (!isPlainObject(payload)) throw new Error("Nieprawidłowy payload.");

  const id = payload.id ? ensureSafeOfferId(payload.id) : makeId();
  const filePath = resolveOfferFilePath(id);

  // ✅ merge z istniejącą ofertą, żeby nie zgubić meta ustawień (waluta/język/VAT)
  const existing = fs.existsSync(filePath) ? readJsonSafe(filePath, null) : null;
  const existingMeta = existing?.meta || null;
  const itemsChanged = didOfferItemsVersionChange(existing?.items, payload?.items);
  const nowIso = new Date().toISOString();

  const next = {
    ...(existing || {}), // zachowaj ewentualne brakujące rzeczy z pliku
    ...payload, // renderer ma pierwszeństwo dla fields/items/totals
    id,
    meta: normalizeOfferMeta(
      {
        ...(existingMeta || {}),
        ...(payload.meta || {}),
        updatedAt: nowIso,
        lastItemsEditedAt: itemsChanged
          ? nowIso
          : (payload?.meta?.lastItemsEditedAt || existingMeta?.lastItemsEditedAt || existingMeta?.updatedAt || existingMeta?.createdAt || nowIso),
      },
      null
    ),
  };

  writeJsonSafe(filePath, next);
  maybeSaveClientFromOffer(next);

  const idx = readOffersIndex();
  const ids = Array.isArray(idx.ids) ? idx.ids : [];
  const without = ids.filter((x) => x !== id);
  without.unshift(id);
  writeOffersIndex({ ids: without });

  return next;
});

ipcMain.handle("offers:delete", async (_evt, id) => {
  const safeId = ensureSafeOfferId(id);
  const p = resolveOfferFilePath(safeId);
  if (fs.existsSync(p)) fs.unlinkSync(p);
  const idx = readOffersIndex();
  const ids = (idx.ids || []).filter((x) => x !== safeId);
  writeOffersIndex({ ids });
  return { ok: true };
});

ipcMain.handle("offers:deleteAll", async () => {
  return clearAllOffersData();
});

ipcMain.handle("offers:duplicate", async (_evt, id) => {
  const srcPath = resolveOfferFilePath(id);
  if (!fs.existsSync(srcPath)) throw new Error("Oferta nie istnieje");

  const src = readJsonSafe(srcPath, null);
  const fresh = await createFreshOfferPayload();

  const srcMeta = src?.meta || {};
  const keepSettingsMeta = {
    offerCcy: srcMeta.offerCcy,
    lang: srcMeta.lang,
    vatCode: srcMeta.vatCode,
  };

  // ✅ FIELDS: skopiuj, ale ustaw ważność na dziś
  const fields = { ...(src?.fields || {}) };
  fields.validUntil = todayYMD();

  // (opcjonalnie) jeśli chcesz czyścić "Dodatkowe ustalenia" przy duplikacji, odkomentuj:
  // fields.termsExtra = "";

  const payload = {
    ...fresh,
    meta: normalizeOfferMeta(
      {
        ...fresh.meta,
        ...keepSettingsMeta,
        updatedAt: new Date().toISOString(),
        lastItemsEditedAt: new Date().toISOString(),
      },
      null
    ),
    fields,
    items: src.items || [],
    totals: src.totals || null,
  };

  writeJsonSafe(resolveOfferFilePath(payload.id), payload);

  const idx = readOffersIndex();
  const ids = Array.isArray(idx.ids) ? idx.ids : [];
  const without = ids.filter((x) => x !== payload.id);
  without.unshift(payload.id);
  writeOffersIndex({ ids: without });

  return payload;
});

// ===== IPC: zapisywanie/odczyt stanu (JSON) =====
ipcMain.handle("file:saveJson", async (_evt, { defaultName, data }) => {
  const res = await dialog.showSaveDialog({
    title: "Zapisz ofertę (JSON)",
    defaultPath: defaultName || "oferta.json",
    filters: [{ name: "JSON", extensions: ["json"] }],
  });
  if (res.canceled || !res.filePath) return { ok: false, canceled: true };

  fs.writeFileSync(res.filePath, JSON.stringify(data, null, 2), "utf-8");
  return { ok: true, path: res.filePath };
});

ipcMain.handle("file:loadJson", async () => {
  const res = await dialog.showOpenDialog({
    title: "Wczytaj ofertę (JSON)",
    properties: ["openFile"],
    filters: [{ name: "JSON", extensions: ["json"] }],
  });
  if (res.canceled || !res.filePaths?.[0]) return { ok: false, canceled: true };

  const content = fs.readFileSync(res.filePaths[0], "utf-8");
  return { ok: true, path: res.filePaths[0], data: JSON.parse(content) };
});

// ===== IPC: placeholder pod eksport Excel/PDF =====
ipcMain.handle("export:excel", async (_evt, { defaultName, buffer }) => {
  const res = await dialog.showSaveDialog({
    title: "Zapisz Excel",
    defaultPath: defaultName || "ESUS.xlsx",
    filters: [{ name: "Excel", extensions: ["xlsx"] }],
  });
  if (res.canceled || !res.filePath) return { ok: false, canceled: true };

  fs.writeFileSync(res.filePath, Buffer.from(buffer));
  return { ok: true, path: res.filePath };
});

ipcMain.handle("export:pdfFromHtml", async (_evt, { defaultName, html, dialogTitle }) => {
  const safeDefaultName = String(defaultName || "dokument.pdf").toLowerCase().endsWith(".pdf")
    ? String(defaultName || "dokument.pdf")
    : `${String(defaultName || "dokument")}.pdf`;
  const res = await dialog.showSaveDialog({
    title: String(dialogTitle || "Eksportuj dokument do PDF"),
    defaultPath: safeDefaultName,
    filters: [{ name: "PDF", extensions: ["pdf"] }],
  });
  if (res.canceled || !res.filePath) return { ok: false, canceled: true };

  const tempPath = path.join(
    app.getPath("temp"),
    `esus-document-${process.pid}-${Date.now()}.html`
  );
  let exportWin = null;

  try {
    fs.writeFileSync(tempPath, String(html || ""), "utf-8");
    exportWin = new BrowserWindow({
      show: false,
      width: 1100,
      height: 900,
      webPreferences: {
        contextIsolation: true,
        nodeIntegration: false,
        sandbox: true,
      },
    });

    await exportWin.loadFile(tempPath);
    await exportWin.webContents.executeJavaScript(`
      Promise.race([
        Promise.all([
          document.fonts ? document.fonts.ready : Promise.resolve(),
          ...Array.from(document.images).map((image) => image.complete
            ? Promise.resolve()
            : new Promise((resolve) => {
                image.addEventListener("load", resolve, { once: true });
                image.addEventListener("error", resolve, { once: true });
              }))
        ]),
        new Promise((resolve) => setTimeout(resolve, 5000))
      ])
    `);

    if (String(html || "").includes('name="esus-document-style" content="unified"')) {
      await exportWin.webContents.executeJavaScript('document.documentElement.classList.add("native-pdf-export")');
    }
    const pdf = await exportWin.webContents.printToPDF({
      printBackground: true,
      pageSize: "A4",
      preferCSSPageSize: true,
      ...(String(html || "").includes('name="esus-document-style" content="unified"') ? {
        displayHeaderFooter: true,
        headerTemplate: '<div style="position:absolute;top:0;left:0;width:100%;height:6mm;background:#009aff;-webkit-print-color-adjust:exact"></div>',
        footerTemplate: '<div style="width:100%;height:32mm;margin:0 15mm 0 20mm;font-size:6.5pt;color:#202b3c"><div style="text-align:right;margin-bottom:3mm">Seite <span class="pageNumber"></span> von <span class="totalPages"></span></div>' + (String(html).match(/<footer class="footer"[\s\S]*?<\/footer>/)?.[0] || "") + '</div>',
      } : {}),
    });
    fs.writeFileSync(res.filePath, pdf);
    return { ok: true, path: res.filePath };
  } finally {
    if (exportWin && !exportWin.isDestroyed()) exportWin.destroy();
    try {
      if (fs.existsSync(tempPath)) fs.unlinkSync(tempPath);
    } catch {}
  }
});

ipcMain.handle("window:minimize", (evt) => {
  const w = BrowserWindow.fromWebContents(evt.sender);
  w?.minimize();
});

ipcMain.handle("app:getVersion", () => {
  return app.getVersion();
});

ipcMain.handle("window:toggleMaximize", (evt) => {
  const w = BrowserWindow.fromWebContents(evt.sender);
  if (!w) return { maximized: false };

  if (w.isMaximized()) w.unmaximize();
  else w.maximize();

  return { maximized: w.isMaximized() };
});

ipcMain.handle("window:close", (evt) => {
  const w = BrowserWindow.fromWebContents(evt.sender);
  w?.close();
});

ipcMain.handle("window:confirmClose", (evt) => {
  const w = BrowserWindow.fromWebContents(evt.sender);
  if (!w) return;
  windowCloseApproved = true;
  w.close();
});

ipcMain.handle("window:isMaximized", (evt) => {
  const w = BrowserWindow.fromWebContents(evt.sender);
  return { maximized: !!w?.isMaximized() };
});

ipcMain.handle("offers:nextSeq", async (_evt, { initials, year, month }) => {
  const ini = String(initials || "XX").trim().toUpperCase() || "XX";
  const y = Number(year) || new Date().getFullYear();
  const m = Number(month) || new Date().getMonth() + 1;
  return computeNextSeqFromOffers(ini, y, m);
});

// ===== Auto-update (electron-updater) =====
let _updaterInited = false;
function initAutoUpdater(mainWin) {
  if (_updaterInited || !mainWin) return;
  _updaterInited = true;

  autoUpdater.autoDownload = false;
  autoUpdater.autoInstallOnAppQuit = false;

  const updState = {
    available: null,
    downloaded: null,
    error: null,
  };

  autoUpdater.on("update-available", (info) => {
    updState.available = { version: info?.version };
    mainWin.webContents.send("upd:update-available", updState.available);
  });

  autoUpdater.on("download-progress", (p) => {
    mainWin.webContents.send("upd:download-progress", {
      percent: Math.round(p?.percent ?? 0),
    });
  });

  autoUpdater.on("update-downloaded", (info) => {
    updState.downloaded = { version: info?.version };
    mainWin.webContents.send("upd:update-downloaded", updState.downloaded);
  });

  autoUpdater.on("error", (err) => {
    updState.error = { message: String(err?.message || err) };
    mainWin.webContents.send("upd:update-error", updState.error);
  });

  mainWin.webContents.on("did-finish-load", () => {
    if (updState.available) mainWin.webContents.send("upd:update-available", updState.available);
    if (updState.downloaded) mainWin.webContents.send("upd:update-downloaded", updState.downloaded);
    if (updState.error) mainWin.webContents.send("upd:update-error", updState.error);
  });

  ipcMain.handle("upd:getStatus", async () => updState);
  ipcMain.handle("upd:download", async () => {
    await autoUpdater.downloadUpdate();
    return true;
  });
  ipcMain.handle("upd:quitAndInstall", async () => {
    autoUpdater.quitAndInstall(false, true);
    return true;
  });

  autoUpdater.checkForUpdates();
}
