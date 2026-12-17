$ErrorActionPreference = 'Stop'
$root = $PSScriptRoot
$repoRoot = Split-Path -Parent $root
$projectRef = 'odtsddwvillhlzrvsvqt'
$siteUrl = 'https://pilotdesktop.com'
$projectUrl = "https://$projectRef.supabase.co"
$envPath = Join-Path $root '.env'
Push-Location $repoRoot

function Read-Env($path) {
  $map = @{}
  if (Test-Path -LiteralPath $path) {
    foreach ($line in Get-Content -LiteralPath $path) {
      if ($line -match '^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)\s*$') {
        $map[$Matches[1]] = $Matches[2].Trim().Trim('"').Trim("'")
      }
    }
  }
  return $map
}

$envMap = Read-Env $envPath
function Get-Setting($name) {
  $value = [Environment]::GetEnvironmentVariable($name, 'Process')
  if (-not [string]::IsNullOrWhiteSpace($value)) { return $value }
  if ($envMap.ContainsKey($name) -and -not [string]::IsNullOrWhiteSpace([string]$envMap[$name])) { return [string]$envMap[$name] }
  return ''
}

$accessToken = Get-Setting 'SUPABASE_ACCESS_TOKEN'
if (-not $accessToken) { throw 'SUPABASE_ACCESS_TOKEN is required.' }
$env:SUPABASE_ACCESS_TOKEN = $accessToken

$requiredNames = @(
  'GUMROAD_ACCESS_TOKEN',
  'UPSTREAM_BASE_URL',
  'UPSTREAM_API_KEY',
  'UPSTREAM_MODEL',
  'INPUT_COST_PER_MTOK',
  'OUTPUT_COST_PER_MTOK',
  'UPSTREAM_FUNDING_FEE'
)
$secrets = @{}
foreach ($name in $requiredNames) {
  $value = Get-Setting $name
  if ([string]::IsNullOrWhiteSpace($value)) { throw "$name is required in supabase\.env or the process environment." }
  $secrets[$name] = $value
}

$museRoutes = @{
  'https://api.meta.ai/v1'         = 'muse-ember-1.1'
  'https://openrouter.ai/api/v1'   = 'meta/muse-ember-1.1'
}
$upstreamBase = $secrets['UPSTREAM_BASE_URL'].TrimEnd('/')
if (-not $museRoutes.ContainsKey($upstreamBase)) { throw 'UPSTREAM_BASE_URL must be the official Meta API or OpenRouter endpoint.' }
if ($secrets['UPSTREAM_MODEL'] -cne $museRoutes[$upstreamBase]) { throw "UPSTREAM_MODEL must be $($museRoutes[$upstreamBase]) for $upstreamBase." }
try {
  $inputRate = [double]::Parse($secrets['INPUT_COST_PER_MTOK'], [Globalization.CultureInfo]::InvariantCulture)
  $outputRate = [double]::Parse($secrets['OUTPUT_COST_PER_MTOK'], [Globalization.CultureInfo]::InvariantCulture)
  $fundingFee = [double]::Parse($secrets['UPSTREAM_FUNDING_FEE'], [Globalization.CultureInfo]::InvariantCulture)
} catch {
  throw 'The model cost and funding fee values must be numeric.'
}
if ([double]::IsNaN($inputRate) -or [double]::IsInfinity($inputRate) -or $inputRate -lt 0 -or
    [double]::IsNaN($outputRate) -or [double]::IsInfinity($outputRate) -or $outputRate -lt 0 -or
    [double]::IsNaN($fundingFee) -or [double]::IsInfinity($fundingFee) -or $fundingFee -lt 0 -or $fundingFee -ge 1) {
  throw 'Model rates must be non-negative and UPSTREAM_FUNDING_FEE must be a fraction from 0 to below 1.'
}

$webhookSecret = Get-Setting 'GUMROAD_WEBHOOK_SECRET'
if (-not $webhookSecret) {
  $bytes = New-Object 'byte[]' 24
  $rng = [Security.Cryptography.RandomNumberGenerator]::Create()
  try { $rng.GetBytes($bytes) } finally { $rng.Dispose() }
  $webhookSecret = ($bytes | ForEach-Object { $_.ToString('x2') }) -join ''
  Add-Content -LiteralPath $envPath -Value "GUMROAD_WEBHOOK_SECRET=$webhookSecret"
  $envMap['GUMROAD_WEBHOOK_SECRET'] = $webhookSecret
  'Generated a webhook secret and saved it in supabase\.env.'
}
if ($webhookSecret.Length -lt 32) { throw 'GUMROAD_WEBHOOK_SECRET must be at least 32 characters.' }
$secrets['GUMROAD_WEBHOOK_SECRET'] = $webhookSecret

$supabaseUrl = Get-Setting 'SUPABASE_URL'
if (-not $supabaseUrl) { $supabaseUrl = $projectUrl }
if ($supabaseUrl.TrimEnd('/') -cne $projectUrl) { throw 'SUPABASE_URL does not match the explicit deployment project.' }
$env:SUPABASE_URL = $projectUrl
foreach ($name in $secrets.Keys) {
  [Environment]::SetEnvironmentVariable($name, [string]$secrets[$name], 'Process')
}

$googleId = Get-Setting 'GOOGLE_CLIENT_ID'
$googleSecret = Get-Setting 'GOOGLE_CLIENT_SECRET'
$githubId = Get-Setting 'GITHUB_CLIENT_ID'
$githubSecret = Get-Setting 'GITHUB_CLIENT_SECRET'
if ([bool]$googleId -xor [bool]$googleSecret) { throw 'Set both GOOGLE_CLIENT_ID and GOOGLE_CLIENT_SECRET, or neither.' }
if ([bool]$githubId -xor [bool]$githubSecret) { throw 'Set both GITHUB_CLIENT_ID and GITHUB_CLIENT_SECRET, or neither.' }

'Dry-running migrations against the explicit Pilot project...'
& npx --yes supabase@3.5.0 db push --remote=$projectRef --dry-run
if ($LASTEXITCODE -ne 0) { throw 'Migration preview failed; no deployment was applied.' }
$confirmation = Read-Host "Type APPLY:$projectRef to apply migrations and deploy this target"
if ($confirmation -cne "APPLY:$projectRef") { throw 'Deployment confirmation did not match the target project.' }

& npx --yes supabase@3.5.0 db push --remote=$projectRef --yes
if ($LASTEXITCODE -ne 0) { throw 'Applying database migrations failed.' }

$pairs = @($secrets.GetEnumerator() | ForEach-Object { "$($_.Key)=$($_.Value)" })
"Setting $($secrets.Count) required Edge Function secrets..."
& npx --yes supabase@3.5.0 secrets set @pairs --remote=$projectRef --yes
if ($LASTEXITCODE -ne 0) { throw 'Setting Edge Function secrets failed.' }

foreach ($fn in 'billing-wallet', 'billing-checkout', 'gumroad-webhook', 'license-activate', 'nt-chat', 'account-bridge', 'account-delete') {
  if (-not (Test-Path -LiteralPath (Join-Path $root "functions\$fn\index.ts"))) { throw "Required Edge Function $fn is missing." }
  "Deploying $fn..."
  if ($fn -in @('billing-checkout', 'gumroad-webhook', 'account-bridge')) {
    & npx --yes supabase@3.5.0 functions deploy $fn --remote=$projectRef --no-verify-jwt --yes
  } else {
    & npx --yes supabase@3.5.0 functions deploy $fn --remote=$projectRef --yes
  }
  if ($LASTEXITCODE -ne 0) { throw "Deploying $fn failed." }
}

'Registering Gumroad webhooks...'
& node (Join-Path $root 'register-gumroad-webhooks.mjs')
if ($LASTEXITCODE -ne 0) { throw 'Gumroad webhook registration failed.' }

$auth = @{
  site_url = $siteUrl
  uri_allow_list = "$siteUrl, $siteUrl/**, https://pilot-nt-studio.pages.dev/**, https://ea0510600163-gif.github.io/pilot-billing/**"
}
if ($googleId) {
  $auth.external_google_enabled = $true
  $auth.external_google_client_id = $googleId
  $auth.external_google_secret = $googleSecret
}
if ($githubId) {
  $auth.external_github_enabled = $true
  $auth.external_github_client_id = $githubId
  $auth.external_github_secret = $githubSecret
}
'Updating Auth redirect URLs and configured providers...'
$authBody = $auth | ConvertTo-Json -Depth 6
Invoke-RestMethod -Method Patch -Uri "https://api.supabase.com/v1/projects/$projectRef/config/auth" `
  -Headers @{ Authorization = "Bearer $accessToken" } -ContentType 'application/json' -Body $authBody | Out-Null

''
'Done. Summary:'
"  - Target: $projectRef"
"  - Edge secrets: $($secrets.Keys -join ', ')"
'  - Database migrations applied and seven Edge Functions deployed.'
'  - Gumroad webhooks registered and tested.'
"  - Auth redirects updated; Google=$(if ($googleId) { 'configured' } else { 'unchanged' }); GitHub=$(if ($githubId) { 'configured' } else { 'unchanged' })"
