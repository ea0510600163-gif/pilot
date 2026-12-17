param([Parameter(Mandatory = $true)][string]$Version)

$ErrorActionPreference = 'Stop'
Set-Location (Split-Path $PSScriptRoot -Parent)

function Step($name, [scriptblock]$run) {
  Write-Host "`n==> $name" -ForegroundColor Cyan
  & $run
  if ($LASTEXITCODE -and $LASTEXITCODE -ne 0) { throw "$name failed (exit $LASTEXITCODE)" }
}

if ($Version -notmatch '^\d+\.\d+\.\d+$') { throw "Version must look like 1.0.15" }

Step "Set version $Version" { npm version $Version --no-git-tag-version --allow-same-version | Out-Null }

Step "Point billing site at v$Version" {
  Get-ChildItem billing -Include *.html, *.js -Recurse | ForEach-Object {
    $text = [IO.File]::ReadAllText($_.FullName)
    $next = $text -replace 'releases/(download|tag)/v\d+\.\d+\.\d+', "releases/`$1/v$Version" `
                  -replace '>v\d+\.\d+\.\d+<', ">v$Version<" `
                  -replace 'Pilot-Setup-\d+\.\d+\.\d+', "Pilot-Setup-$Version" `
                  -replace '("softwareVersion"\s*:\s*")\d+\.\d+\.\d+', "`${1}$Version"
    if ($next -ne $text) { [IO.File]::WriteAllText($_.FullName, $next, (New-Object Text.UTF8Encoding $false)); Write-Host "  updated $($_.Name)" }
  }
}

Step "Typecheck" { npm run typecheck }
Step "Tests" { npm test }
Step "Build, upload installer, verify download" { npm run release }

Write-Host "`nDone: v$Version is on GitHub." -ForegroundColor Green
Write-Host "Last step: tell Claude 'shipped' so it applies the new pilot_windows_version migration on Supabase." -ForegroundColor Yellow
