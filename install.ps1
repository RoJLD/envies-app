<#
.SYNOPSIS
  Envies's installer, from the hub's app kit (web template): a plan by default, -Apply to do it. Safe to run again.

.DESCRIPTION
  Each step says what it does, whether it is already done, and how to do it. The kit's steps prepare the data
  bucket Claude reads and writes (kit.json "bucket", out of git), check Node.js and pnpm, the kit's shared web code
  in vendor\hub-web-kit, install the dependencies at the lockfile, and draw the PWA icons in web\icons from
  web\manifest.webmanifest once (tools\make-icons.mjs; pnpm icons draws them again); add the app's own steps to $steps.

.PARAMETER Apply
  Run the steps that are not done. Without it, only the plan is printed.

.EXAMPLE
  .\install.ps1
  .\install.ps1 -Apply
#>
param([switch]$Apply)
$ErrorActionPreference = 'Stop'
$root = $PSScriptRoot
$kit = Get-Content -LiteralPath (Join-Path $root 'kit.json') -Raw | ConvertFrom-Json
$bucket = Join-Path $root $kit.bucket
$lock = Join-Path $root 'pnpm-lock.yaml'
$stamp = Join-Path $root 'node_modules\.hub-lock.sha256'
$webIgnore = @('node_modules/', 'dist/', '.wrangler/', 'reports/', 'coverage/', '.dev.vars')
function Get-WebIgnoreMissing([string]$file) {
    # The web lines the .gitignore lacks (an exact line, its spaces trimmed).
    $have = if (Test-Path -LiteralPath $file) { @(Get-Content -LiteralPath $file | ForEach-Object { $_.Trim() }) } else { @() }
    return @($webIgnore | Where-Object { $_ -notin $have })
}
$bundle = Join-Path $root 'dist\server.js'
$bundleInputs = @('src', 'vendor\hub-web-kit', 'tools\build-server.mjs', 'package.json', 'pnpm-lock.yaml')
function Test-BundleFresh {
    # The bundle is there and no input (the manifest's launcher.build.inputs) was written after it.
    if (-not (Test-Path -LiteralPath $bundle)) { return $false }
    $built = (Get-Item -LiteralPath $bundle).LastWriteTimeUtc
    foreach ($i in $bundleInputs) {
        $p = Join-Path $root $i
        if (-not (Test-Path -LiteralPath $p)) { continue }
        # A file's own path lists the file itself.
        if (@(Get-ChildItem -LiteralPath $p -Recurse -File -Force -ErrorAction SilentlyContinue | Where-Object { $_.LastWriteTimeUtc -gt $built }).Count -gt 0) { return $false }
    }
    return $true
}

$steps = @(
    @{ name = 'bucket'; what = "the data bucket $($kit.bucket): inbox, outbox, done"
       done = { @('inbox', 'outbox', 'done') | ForEach-Object { Test-Path -LiteralPath (Join-Path $bucket $_) } | Where-Object { -not $_ } | Measure-Object | ForEach-Object { $_.Count -eq 0 } }
       run = { foreach ($d in 'inbox', 'outbox', 'done') { New-Item -ItemType Directory -Force -Path (Join-Path $bucket $d) | Out-Null } } },
    @{ name = 'gitignore'; what = 'data/ kept out of git (personal data, the bucket)'
       done = { (Test-Path -LiteralPath (Join-Path $root '.gitignore')) -and (Select-String -LiteralPath (Join-Path $root '.gitignore') -Pattern '^data/\s*$' -Quiet) }
       run = { Add-Content -LiteralPath (Join-Path $root '.gitignore') -Value "`n# the hub kit's data bucket and personal data stay out of git`ndata/" } },
    # The .gitignore is the brain's (brain init writes it, KF-5); the web layer adds the lines it needs, each once.
    @{ name = 'gitignore-web'; what = 'the build and tool outputs kept out of git (node_modules/, dist/, .wrangler/, reports/, coverage/, .dev.vars)'
       done = { $gi = Join-Path $root '.gitignore'; (Test-Path -LiteralPath $gi) -and -not (Get-WebIgnoreMissing $gi) }
       run = { $gi = Join-Path $root '.gitignore'; Add-Content -LiteralPath $gi -Value ("`n# the web app's build and tool outputs`n" + ((Get-WebIgnoreMissing $gi) -join "`n")) } },
    @{ name = 'node'; what = 'Node.js 24 or later, on the PATH'
       done = { if (-not (Get-Command node -ErrorAction SilentlyContinue)) { $false } else { [int]((& node --version).TrimStart('v').Split('.')[0]) -ge 24 } }
       run = { throw 'install Node.js 24 or later (https://nodejs.org), then run this again' } },
    @{ name = 'pnpm'; what = 'pnpm on the PATH (the hub''s install.ps1 installs it machine-wide, hub-apps ADR-002)'
       done = { [bool](Get-Command pnpm -ErrorAction SilentlyContinue) }
       run = { throw 'run the hub''s install.ps1 -Apply (machines\<HOST>.json tools.pnpm.version), then run this again' } },
    @{ name = 'web-kit'; what = 'the kit''s shared web code in vendor\hub-web-kit (@hub/web-kit), committed with the app'
       done = { Test-Path -LiteralPath (Join-Path $root 'vendor\hub-web-kit\package.json') }
       run = { throw "in the hub: .\hub.ps1 kit-update $($kit.app) -Apply (it copies kit\web here), then run this again" } },
    @{ name = 'deps'; what = 'the dependencies at pnpm-lock.yaml (pnpm install --frozen-lockfile; the first install writes the lockfile, to commit); again after a pull that changed it'
       done = { (Test-Path -LiteralPath $lock) -and (Test-Path -LiteralPath $stamp) -and ((Get-Content -LiteralPath $stamp -Raw).Trim() -eq (Get-FileHash -LiteralPath $lock -Algorithm SHA256).Hash) }
       run = { Push-Location $root
               try {
                   if (Test-Path -LiteralPath $lock) { & pnpm install --frozen-lockfile } else { & pnpm install }
                   if ($LASTEXITCODE) { throw "pnpm install failed ($LASTEXITCODE)" }
                   Set-Content -LiteralPath $stamp -Value (Get-FileHash -LiteralPath $lock -Algorithm SHA256).Hash -Encoding ascii
               } finally { Pop-Location } } },
    # The hub's launch runs the bundle (node dist\server.js, hub-apps ADR-029) and rebuilds it itself when a source
    # is newer; this step builds it once the dependencies are in, so the first launch has nothing to build.
    @{ name = 'build'; what = 'the server bundle dist\server.js (pnpm build: esbuild, so node starts plain JavaScript); again when a source is newer'
       done = { Test-BundleFresh }
       run = { Push-Location $root
               try { & pnpm build; if ($LASTEXITCODE) { throw "pnpm build failed ($LASTEXITCODE)" } } finally { Pop-Location } } },
    # The PWA's icons (hub-apps ADR-028): drawn once from the manifest; an app's own drawing is never redrawn here.
    @{ name = 'icons'; what = 'the PWA icons in web\icons (node tools\make-icons.mjs: the initial on the manifest''s theme_color, app.ico for the hub''s shortcut)'
       done = { Test-Path -LiteralPath (Join-Path $root 'web\icons\icon-512.png') }
       run = { & node (Join-Path $root 'tools\make-icons.mjs'); if ($LASTEXITCODE) { throw "make-icons failed ($LASTEXITCODE)" } } }
    # The app's own steps go here (a build, a shortcut), each with name, what, done and run.
)

$todo = 0
foreach ($s in $steps) {
    $isDone = [bool](& $s.done)
    Write-Output ("[{0}] {1,-10} {2}" -f $(if ($isDone) { 'done' } else { 'todo' }), $s.name, $s.what)
    if (-not $isDone) {
        $todo++
        if ($Apply) { & $s.run; Write-Output "       -> done" }
    }
}
if (-not $Apply -and $todo -gt 0) { Write-Output "$todo step(s) to do: run .\install.ps1 -Apply" }
