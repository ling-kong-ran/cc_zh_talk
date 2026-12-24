<#
.SYNOPSIS
  One-click installer/uninstaller for cc_zh_talk (zh-en-bridge) Claude Code Mod on Windows.

.EXAMPLE
  powershell -ExecutionPolicy Bypass -File .\install.ps1
  powershell -ExecutionPolicy Bypass -File .\install.ps1 -Uninstall
#>

[CmdletBinding()]
param(
  [switch]$Uninstall
)

$ErrorActionPreference = 'Stop'

$PluginName = 'zh-en-bridge'
$MarketplaceName = 'local-mods'
$PluginId = "$PluginName@$MarketplaceName"

$ClaudeDir = Join-Path $env:USERPROFILE '.claude'
$LocalModsDir = Join-Path $ClaudeDir $MarketplaceName
$TargetDir = Join-Path $LocalModsDir $PluginName
$MarketplaceManifestDir = Join-Path $LocalModsDir '.claude-plugin'
$MarketplaceManifestPath = Join-Path $MarketplaceManifestDir 'marketplace.json'
$CacheBaseDir = Join-Path $ClaudeDir "plugins\cache\$MarketplaceName\$PluginName"
$InstalledPluginsPath = Join-Path $ClaudeDir 'plugins\installed_plugins.json'
$SettingsPath = Join-Path $ClaudeDir 'settings.json'

$Utf8NoBom = New-Object System.Text.UTF8Encoding($false)

function Write-Utf8NoBom {
  param([string]$Path, [string]$Text)
  $parent = Split-Path -Parent $Path
  if ($parent -and -not (Test-Path $parent)) {
    New-Item -ItemType Directory -Force -Path $parent | Out-Null
  }
  [System.IO.File]::WriteAllText($Path, $Text, $Utf8NoBom)
}

function Read-JsonFile {
  param([string]$Path, [hashtable]$Default)
  if (-not (Test-Path $Path)) {
    return $Default
  }
  $raw = [System.IO.File]::ReadAllText($Path, $Utf8NoBom).TrimStart([char]0xFEFF)
  if ([string]::IsNullOrWhiteSpace($raw)) {
    return $Default
  }
  return ($raw | ConvertFrom-Json)
}

function ConvertTo-HashtableDeep {
  param($InputObject)
  if ($null -eq $InputObject) { return $null }
  if ($InputObject -is [System.Collections.IDictionary]) {
    $ht = [ordered]@{}
    foreach ($k in $InputObject.Keys) {
      $ht[$k] = ConvertTo-HashtableDeep $InputObject[$k]
    }
    return $ht
  }
  if ($InputObject -is [pscustomobject]) {
    $ht = [ordered]@{}
    foreach ($prop in $InputObject.PSObject.Properties) {
      $ht[$prop.Name] = ConvertTo-HashtableDeep $prop.Value
    }
    return $ht
  }
  if ($InputObject -is [System.Collections.IEnumerable] -and -not ($InputObject -is [string])) {
    $list = New-Object System.Collections.ArrayList
    foreach ($item in $InputObject) {
      [void]$list.Add((ConvertTo-HashtableDeep $item))
    }
    return ,$list.ToArray()
  }
  return $InputObject
}

function Write-JsonFile {
  param([string]$Path, $Object)
  $json = $Object | ConvertTo-Json -Depth 20
  Write-Utf8NoBom -Path $Path -Text ($json + "`n")
}

if ($Uninstall) {
  Write-Host "[cc_zh_talk] Uninstalling $PluginId..." -ForegroundColor Cyan

  if (Test-Path $TargetDir) {
    Remove-Item -Path $TargetDir -Recurse -Force
    Write-Host "  - Removed $TargetDir"
  }
  if (Test-Path $CacheBaseDir) {
    Remove-Item -Path $CacheBaseDir -Recurse -Force
    Write-Host "  - Removed $CacheBaseDir"
  }

  if (Test-Path $MarketplaceManifestPath) {
    $mp = ConvertTo-HashtableDeep (Read-JsonFile -Path $MarketplaceManifestPath -Default @{})
    if ($mp.Contains('plugins') -and $mp['plugins']) {
      $mp['plugins'] = @($mp['plugins'] | Where-Object { $_['name'] -ne $PluginName })
      Write-JsonFile -Path $MarketplaceManifestPath -Object $mp
      Write-Host "  - Updated $MarketplaceManifestPath"
    }
  }

  if (Test-Path $InstalledPluginsPath) {
    $ip = ConvertTo-HashtableDeep (Read-JsonFile -Path $InstalledPluginsPath -Default @{ version = 2; plugins = [ordered]@{} })
    if ($ip.Contains('plugins') -and $ip['plugins'].Contains($PluginId)) {
      $ip['plugins'].Remove($PluginId)
      Write-JsonFile -Path $InstalledPluginsPath -Object $ip
      Write-Host "  - Updated $InstalledPluginsPath"
    }
  }

  if (Test-Path $SettingsPath) {
    $settings = ConvertTo-HashtableDeep (Read-JsonFile -Path $SettingsPath -Default @{})
    if ($settings.Contains('enabledPlugins') -and $settings['enabledPlugins'].Contains($PluginId)) {
      $settings['enabledPlugins'].Remove($PluginId)
      Write-JsonFile -Path $SettingsPath -Object $settings
      Write-Host "  - Updated $SettingsPath"
    }
  }

  Write-Host "[cc_zh_talk] Uninstalled. Restart Claude CLI / Claude Desktop to take effect." -ForegroundColor Green
  exit 0
}

# Validate repo layout
$SourceRoot = $PSScriptRoot
$PluginManifestSrc = Join-Path $SourceRoot '.claude-plugin\plugin.json'
if (-not (Test-Path $PluginManifestSrc)) {
  throw "Cannot find .claude-plugin\plugin.json next to install.ps1. Run this script from the cc_zh_talk repository root."
}

$PluginManifest = Read-JsonFile -Path $PluginManifestSrc -Default @{}
$Version = if ($PluginManifest.version) { [string]$PluginManifest.version } else { '0.1.0' }
$CacheDir = Join-Path $CacheBaseDir $Version

Write-Host "[cc_zh_talk] Installing $PluginId (v$Version)..." -ForegroundColor Cyan

# 1. Copy plugin files to ~/.claude/local-mods/zh-en-bridge and plugin cache
foreach ($dest in @($TargetDir, $CacheDir)) {
  if (Test-Path $dest) {
    Remove-Item -Path $dest -Recurse -Force
  }
  New-Item -ItemType Directory -Force -Path $dest | Out-Null
  foreach ($sub in @('.claude-plugin', 'hooks', 'types')) {
    $from = Join-Path $SourceRoot $sub
    if (Test-Path $from) {
      Copy-Item -Path $from -Destination $dest -Recurse -Force
    }
  }
}
Write-Host "  - Copied plugin files to $TargetDir"
Write-Host "  - Synced plugin cache to $CacheDir"

# 2. Update ~/.claude/local-mods/.claude-plugin/marketplace.json
$marketplace = ConvertTo-HashtableDeep (Read-JsonFile -Path $MarketplaceManifestPath -Default ([ordered]@{
  name = $MarketplaceName
  owner = [ordered]@{ name = 'local' }
  plugins = @()
}))
if (-not $marketplace.Contains('name')) { $marketplace['name'] = $MarketplaceName }
if (-not $marketplace.Contains('owner')) { $marketplace['owner'] = [ordered]@{ name = 'local' } }
$existingPlugins = @()
if ($marketplace.Contains('plugins') -and $marketplace['plugins']) {
  $existingPlugins = @($marketplace['plugins'] | Where-Object { $_['name'] -ne $PluginName })
}
$existingPlugins += [ordered]@{
  name = $PluginName
  source = "./$PluginName"
}
$marketplace['plugins'] = $existingPlugins
Write-JsonFile -Path $MarketplaceManifestPath -Object $marketplace
Write-Host "  - Registered in $MarketplaceManifestPath"

# 3. Update ~/.claude/plugins/installed_plugins.json
$installed = ConvertTo-HashtableDeep (Read-JsonFile -Path $InstalledPluginsPath -Default ([ordered]@{
  version = 2
  plugins = [ordered]@{}
}))
if (-not $installed.Contains('version')) { $installed['version'] = 2 }
if (-not $installed.Contains('plugins')) { $installed['plugins'] = [ordered]@{} }

$nowIso = (Get-Date).ToUniversalTime().ToString('yyyy-MM-ddTHH:mm:ss.fffZ')
$installed['plugins'][$PluginId] = @(
  [ordered]@{
    scope = 'user'
    installPath = $CacheDir
    version = $Version
    installedAt = $nowIso
    lastUpdated = $nowIso
  }
)
Write-JsonFile -Path $InstalledPluginsPath -Object $installed
Write-Host "  - Registered in $InstalledPluginsPath"

# 4. Update ~/.claude/settings.json (with backup)
if (Test-Path $SettingsPath) {
  Copy-Item -Path $SettingsPath -Destination "$SettingsPath.bak" -Force
}
$settings = ConvertTo-HashtableDeep (Read-JsonFile -Path $SettingsPath -Default ([ordered]@{}))
if (-not $settings.Contains('enabledPlugins')) {
  $settings['enabledPlugins'] = [ordered]@{}
}
$settings['enabledPlugins'][$PluginId] = $true

if (-not $settings.Contains('extraKnownMarketplaces')) {
  $settings['extraKnownMarketplaces'] = [ordered]@{}
}
if (-not $settings['extraKnownMarketplaces'].Contains($MarketplaceName)) {
  $settings['extraKnownMarketplaces'][$MarketplaceName] = [ordered]@{
    source = [ordered]@{
      source = 'directory'
      path = $LocalModsDir
    }
  }
}
Write-JsonFile -Path $SettingsPath -Object $settings
Write-Host "  - Enabled $PluginId in $SettingsPath"

# 5. Friendly check for translation backends
$hasAgy = $null -ne (Get-Command 'agy' -ErrorAction SilentlyContinue)
$hasCodex = $null -ne (Get-Command 'codex' -ErrorAction SilentlyContinue)
if (-not $hasAgy -and -not $hasCodex) {
  Write-Host ""
  Write-Host "[Warning] Neither 'agy' nor 'codex' was found in PATH." -ForegroundColor Yellow
  Write-Host "          Install and sign in to Antigravity CLI (agy) or Codex CLI (codex) before using /zh." -ForegroundColor Yellow
} elseif (-not $hasAgy -and $hasCodex) {
  Write-Host ""
  Write-Host "[Tip] 'codex' detected (no 'agy'). After launching Claude Code, run: /zh backend codex" -ForegroundColor Yellow
}

Write-Host ""
Write-Host "[cc_zh_talk] Installation complete!" -ForegroundColor Green
Write-Host "Restart Claude CLI or Claude Desktop (Code mode) and run /zh status to check." -ForegroundColor Green
