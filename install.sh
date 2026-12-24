#!/usr/bin/env bash
set -euo pipefail

# One-click installer/uninstaller for cc_zh_talk (zh-en-bridge) Claude Code Mod on macOS / Linux.
# Usage:
#   bash ./install.sh
#   bash ./install.sh --uninstall

PLUGIN_NAME="zh-en-bridge"
MARKETPLACE_NAME="local-mods"
PLUGIN_ID="${PLUGIN_NAME}@${MARKETPLACE_NAME}"

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
CLAUDE_DIR="${HOME}/.claude"
LOCAL_MODS_DIR="${CLAUDE_DIR}/${MARKETPLACE_NAME}"
TARGET_DIR="${LOCAL_MODS_DIR}/${PLUGIN_NAME}"
MARKETPLACE_MANIFEST="${LOCAL_MODS_DIR}/.claude-plugin/marketplace.json"
CACHE_BASE_DIR="${CLAUDE_DIR}/plugins/cache/${MARKETPLACE_NAME}/${PLUGIN_NAME}"
INSTALLED_PLUGINS="${CLAUDE_DIR}/plugins/installed_plugins.json"
SETTINGS_FILE="${CLAUDE_DIR}/settings.json"

UNINSTALL=0
if [[ "${1:-}" == "--uninstall" || "${1:-}" == "-u" ]]; then
  UNINSTALL=1
fi

if command -v node >/dev/null 2>&1; then
  JSON_TOOL="node"
elif command -v python3 >/dev/null 2>&1; then
  JSON_TOOL="python3"
else
  echo "[cc_zh_talk] Error: Node.js or Python 3 is required to update Claude JSON config files." >&2
  exit 1
fi

run_json_patch() {
  local mode="$1"
  local version="${2:-0.1.0}"
  local cache_dir="${3:-}"

  if [[ "$JSON_TOOL" == "node" ]]; then
    node - "$mode" "$PLUGIN_NAME" "$MARKETPLACE_NAME" "$PLUGIN_ID" "$LOCAL_MODS_DIR" "$MARKETPLACE_MANIFEST" "$INSTALLED_PLUGINS" "$SETTINGS_FILE" "$version" "$cache_dir" <<'EOF'
const fs = require('fs');
const path = require('path');

const [
  mode,
  pluginName,
  marketplaceName,
  pluginId,
  localModsDir,
  marketplaceManifest,
  installedPluginsPath,
  settingsPath,
  version,
  cacheDir,
] = process.argv.slice(2);

function readJson(file, fallback) {
  if (!fs.existsSync(file)) return fallback;
  const raw = fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, '').trim();
  return raw ? JSON.parse(raw) : fallback;
}

function writeJson(file, data) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify(data, null, 2) + '\n', 'utf8');
}

if (mode === 'uninstall') {
  if (fs.existsSync(marketplaceManifest)) {
    const mp = readJson(marketplaceManifest, {});
    if (Array.isArray(mp.plugins)) {
      mp.plugins = mp.plugins.filter(p => p && p.name !== pluginName);
      writeJson(marketplaceManifest, mp);
    }
  }
  if (fs.existsSync(installedPluginsPath)) {
    const ip = readJson(installedPluginsPath, { version: 2, plugins: {} });
    if (ip.plugins && pluginId in ip.plugins) {
      delete ip.plugins[pluginId];
      writeJson(installedPluginsPath, ip);
    }
  }
  if (fs.existsSync(settingsPath)) {
    const st = readJson(settingsPath, {});
    if (st.enabledPlugins && pluginId in st.enabledPlugins) {
      delete st.enabledPlugins[pluginId];
      writeJson(settingsPath, st);
    }
  }
  process.exit(0);
}

// Install mode
const mp = readJson(marketplaceManifest, {
  name: marketplaceName,
  owner: { name: 'local' },
  plugins: [],
});
mp.name = mp.name || marketplaceName;
mp.owner = mp.owner || { name: 'local' };
mp.plugins = Array.isArray(mp.plugins) ? mp.plugins.filter(p => p && p.name !== pluginName) : [];
mp.plugins.push({ name: pluginName, source: `./${pluginName}` });
writeJson(marketplaceManifest, mp);

const ip = readJson(installedPluginsPath, { version: 2, plugins: {} });
ip.version = ip.version || 2;
ip.plugins = ip.plugins || {};
const nowIso = new Date().toISOString();
ip.plugins[pluginId] = [
  {
    scope: 'user',
    installPath: cacheDir,
    version,
    installedAt: nowIso,
    lastUpdated: nowIso,
  },
];
writeJson(installedPluginsPath, ip);

if (fs.existsSync(settingsPath)) {
  fs.copyFileSync(settingsPath, `${settingsPath}.bak`);
}
const st = readJson(settingsPath, {});
st.enabledPlugins = st.enabledPlugins || {};
st.enabledPlugins[pluginId] = true;
st.extraKnownMarketplaces = st.extraKnownMarketplaces || {};
if (!st.extraKnownMarketplaces[marketplaceName]) {
  st.extraKnownMarketplaces[marketplaceName] = {
    source: {
      source: 'directory',
      path: localModsDir,
    },
  };
}
writeJson(settingsPath, st);
EOF
  else
    python3 - "$mode" "$PLUGIN_NAME" "$MARKETPLACE_NAME" "$PLUGIN_ID" "$LOCAL_MODS_DIR" "$MARKETPLACE_MANIFEST" "$INSTALLED_PLUGINS" "$SETTINGS_FILE" "$version" "$cache_dir" <<'EOF'
import datetime, json, os, shutil, sys

(
    mode,
    plugin_name,
    marketplace_name,
    plugin_id,
    local_mods_dir,
    marketplace_manifest,
    installed_plugins_path,
    settings_path,
    version,
    cache_dir,
) = sys.argv[1:]

def read_json(path, fallback):
    if not os.path.exists(path):
        return fallback
    with open(path, "r", encoding="utf-8-sig") as f:
        raw = f.read().strip()
    return json.loads(raw) if raw else fallback

def write_json(path, data):
    os.makedirs(os.path.dirname(path), exist_ok=True)
    with open(path, "w", encoding="utf-8") as f:
        json.dump(data, f, indent=2, ensure_ascii=False)
        f.write("\n")

if mode == "uninstall":
    if os.path.exists(marketplace_manifest):
        mp = read_json(marketplace_manifest, {})
        if isinstance(mp.get("plugins"), list):
            mp["plugins"] = [p for p in mp["plugins"] if not (isinstance(p, dict) and p.get("name") == plugin_name)]
            write_json(marketplace_manifest, mp)
    if os.path.exists(installed_plugins_path):
        ip = read_json(installed_plugins_path, {"version": 2, "plugins": {}})
        if isinstance(ip.get("plugins"), dict) and plugin_id in ip["plugins"]:
            del ip["plugins"][plugin_id]
            write_json(installed_plugins_path, ip)
    if os.path.exists(settings_path):
        st = read_json(settings_path, {})
        if isinstance(st.get("enabledPlugins"), dict) and plugin_id in st["enabledPlugins"]:
            del st["enabledPlugins"][plugin_id]
            write_json(settings_path, st)
    sys.exit(0)

mp = read_json(marketplace_manifest, {"name": marketplace_name, "owner": {"name": "local"}, "plugins": []})
mp.setdefault("name", marketplace_name)
mp.setdefault("owner", {"name": "local"})
plugins = [p for p in mp.get("plugins", []) if not (isinstance(p, dict) and p.get("name") == plugin_name)]
plugins.append({"name": plugin_name, "source": f"./{plugin_name}"})
mp["plugins"] = plugins
write_json(marketplace_manifest, mp)

ip = read_json(installed_plugins_path, {"version": 2, "plugins": {}})
ip.setdefault("version", 2)
ip.setdefault("plugins", {})
now_iso = datetime.datetime.now(datetime.timezone.utc).strftime("%Y-%m-%dT%H:%M:%S.%f")[:-3] + "Z"
ip["plugins"][plugin_id] = [{
    "scope": "user",
    "installPath": cache_dir,
    "version": version,
    "installedAt": now_iso,
    "lastUpdated": now_iso,
}]
write_json(installed_plugins_path, ip)

if os.path.exists(settings_path):
    shutil.copy2(settings_path, settings_path + ".bak")
st = read_json(settings_path, {})
st.setdefault("enabledPlugins", {})[plugin_id] = True
ekm = st.setdefault("extraKnownMarketplaces", {})
if marketplace_name not in ekm:
    ekm[marketplace_name] = {"source": {"source": "directory", "path": local_mods_dir}}
write_json(settings_path, st)
EOF
  fi
}

if [[ "$UNINSTALL" -eq 1 ]]; then
  echo "[cc_zh_talk] Uninstalling ${PLUGIN_ID}..."
  rm -rf "$TARGET_DIR" "$CACHE_BASE_DIR"
  run_json_patch "uninstall"
  echo "[cc_zh_talk] Uninstalled. Restart Claude CLI / Claude Desktop to take effect."
  exit 0
fi

PLUGIN_MANIFEST="${SCRIPT_DIR}/.claude-plugin/plugin.json"
if [[ ! -f "$PLUGIN_MANIFEST" ]]; then
  echo "[cc_zh_talk] Error: .claude-plugin/plugin.json not found next to install.sh." >&2
  exit 1
fi

if [[ "$JSON_TOOL" == "node" ]]; then
  VERSION="$(node -e "console.log(JSON.parse(require('fs').readFileSync(process.argv[1],'utf8')).version || '0.1.0')" "$PLUGIN_MANIFEST")"
else
  VERSION="$(python3 -c "import json,sys; print(json.load(open(sys.argv[1], encoding='utf-8')).get('version','0.1.0'))" "$PLUGIN_MANIFEST")"
fi

CACHE_DIR="${CACHE_BASE_DIR}/${VERSION}"
echo "[cc_zh_talk] Installing ${PLUGIN_ID} (v${VERSION})..."

for dest in "$TARGET_DIR" "$CACHE_DIR"; do
  rm -rf "$dest"
  mkdir -p "$dest"
  cp -R "${SCRIPT_DIR}/.claude-plugin" "${SCRIPT_DIR}/hooks" "${SCRIPT_DIR}/types" "$dest/"
done

run_json_patch "install" "$VERSION" "$CACHE_DIR"

if ! command -v agy >/dev/null 2>&1 && ! command -v codex >/dev/null 2>&1; then
  echo ""
  echo "[Warning] Neither 'agy' nor 'codex' was found in PATH."
  echo "          Install and sign in to Antigravity CLI (agy) or Codex CLI (codex) before using /zh."
elif ! command -v agy >/dev/null 2>&1 && command -v codex >/dev/null 2>&1; then
  echo ""
  echo "[Tip] 'codex' detected (no 'agy'). After launching Claude Code, run: /zh backend codex"
fi

echo ""
echo "[cc_zh_talk] Installation complete!"
echo "Restart Claude CLI or Claude Desktop (Code mode) and run /zh status to check."
