const MAX_BACKUP_BYTES = 5 * 1024 * 1024;
const MAX_POSITIONS = 2;
const MAX_TRADES = 10000;
const MAX_EVENTS = 10000;

export function validatePaperBackup(input) {
  if (!input || typeof input !== "object" || Array.isArray(input)) {
    throw new Error("Yedek dosyası geçerli bir nesne değil.");
  }
  const state = input.paperState ?? input;
  if (!state || typeof state !== "object" || Array.isArray(state)) {
    throw new Error("Yedek içinde Paper Trading kaydı bulunamadı.");
  }
  if (state.mode !== "PAPER_ONLY" || state.version !== 1) {
    throw new Error("Yedek sürümü veya PAPER_ONLY modu desteklenmiyor.");
  }
  if (!Number.isFinite(state.balance) || state.balance < 0
    || !Number.isFinite(state.initialBalance) || state.initialBalance <= 0) {
    throw new Error("Yedekteki bakiye alanları geçersiz.");
  }
  if (!state.settings || typeof state.settings !== "object"
    || state.settings.allowShort !== false || state.settings.maxLeverage !== 1) {
    throw new Error("Yedek Spot LONG-only / 1x güvenlik ayarlarıyla uyumlu değil.");
  }
  if (!Array.isArray(state.positions) || state.positions.length > MAX_POSITIONS
    || !Array.isArray(state.trades) || state.trades.length > MAX_TRADES
    || !Array.isArray(state.events) || state.events.length > MAX_EVENTS) {
    throw new Error("Yedekteki pozisyon veya geçmiş kayıtları geçersiz ya da sınırı aşıyor.");
  }
  if (state.positions.some((item) => !item || item.side !== "LONG"
    || typeof item.symbol !== "string" || !Number.isFinite(item.entry)
    || !Number.isFinite(item.remainingQty) || item.remainingQty <= 0)) {
    throw new Error("Yedekte geçersiz veya LONG-only kurallarına aykırı pozisyon var.");
  }
  if (state.trades.some((item) => !item || (item.side != null && item.side !== "LONG"))) {
    throw new Error("Yedekte LONG-only kurallarına aykırı işlem kaydı var.");
  }
  return {
    ...state,
    enabled: false,
    positions: state.positions.map((item) => ({ ...item })),
    trades: state.trades.map((item) => ({ ...item })),
    events: state.events.map((item) => ({ ...item })),
    settings: { ...state.settings, allowShort: false, maxLeverage: 1 }
  };
}

export async function readPaperBackupFile(file) {
  if (!file || typeof file.text !== "function") throw new Error("Bir JSON yedek dosyası seç.");
  if (file.size > MAX_BACKUP_BYTES) throw new Error("Yedek dosyası 5 MB sınırını aşıyor.");
  let parsed;
  try {
    parsed = JSON.parse(await file.text());
  } catch {
    throw new Error("Yedek dosyası geçerli JSON biçiminde değil.");
  }
  return validatePaperBackup(parsed);
}

export function createPaperBackup(state) {
  return {
    format: "QUANTUNE_COIN_PAPER_BACKUP",
    formatVersion: 1,
    exportedAt: new Date().toISOString(),
    paperState: state
  };
}
