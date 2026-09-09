[CmdletBinding(SupportsShouldProcess = $true)]
param(
    [Parameter(Mandatory = $true)]
    [ValidateSet('List', 'Add', 'Remove')]
    [string] $Operation,

    [Parameter(Mandatory = $true)]
    [ValidateSet('Account', 'Ledger')]
    [string] $Scope,

    [Parameter(Mandatory = $true)]
    [ValidatePattern('^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$')]
    [string] $SubscriptionId,

    [Parameter(Mandatory = $true)]
    [ValidatePattern('^[A-Za-z0-9][A-Za-z0-9_-]{0,89}$')]
    [string] $ResourceGroup,

    [Parameter(Mandatory = $true)]
    [ValidatePattern('^[A-Za-z0-9][A-Za-z0-9-]{0,59}$')]
    [string] $FunctionApp,

    [string] $Id
)

$ErrorActionPreference = 'Stop'
Set-StrictMode -Version Latest

function ConvertTo-GrantIds {
    param([AllowEmptyString()][string] $Value)
    if ([string]::IsNullOrWhiteSpace($Value)) { return @() }
    if ($Value.Length -gt 40000) { throw 'The selected AI allowlist is invalid; no settings were changed.' }
    $parts = $Value.Split(',')
    if ($parts.Count -gt 1000) { throw 'An AI allowlist may contain at most 1000 UUIDs.' }
    $normalized = foreach ($part in $parts) {
        $candidate = $part.Trim().ToLowerInvariant()
        $uuid = '^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$'
        if ($candidate -notmatch $uuid -and
            $candidate -ne '00000000-0000-0000-0000-000000000000' -and
            $candidate -ne 'ffffffff-ffff-ffff-ffff-ffffffffffff') {
            throw 'AI grants require complete canonical UUIDs, not names, emails, wildcards or empty entries.'
        }
        $candidate
    }
    return @($normalized | Sort-Object -Unique)
}

if ($Operation -eq 'List') {
    if (-not [string]::IsNullOrEmpty($Id)) { throw 'List does not accept an Id.' }
} else {
    $ids = @(ConvertTo-GrantIds $Id)
    if ($ids.Count -ne 1 -or $Id.Contains(',')) { throw 'Add or Remove requires exactly one explicit UUID.' }
    $Id = $ids[0]
}

$setting = if ($Scope -eq 'Account') { 'AI_ALLOWED_ACCOUNT_IDS' } else { 'AI_ALLOWED_LEDGER_IDS' }
$azCommand = Get-Command az -ErrorAction SilentlyContinue
if ($null -eq $azCommand) { throw 'Azure CLI must be installed and already authenticated to the intended tenant.' }
$target = @('--subscription', $SubscriptionId, '--resource-group', $ResourceGroup, '--name', $FunctionApp)

function Invoke-GrantAz {
    param([string[]] $Arguments)
    try {
        $result = & $azCommand.Source @Arguments 2>&1
        if ($LASTEXITCODE -ne 0) { throw 'Azure command failed.' }
        return ($result | Out-String)
    } catch {
        throw 'The Azure grant operation failed. Check operator permissions and the explicit resource target; no raw Azure output is displayed.'
    }
}

function Read-SelectedGrant {
    $arguments = @('functionapp', 'config', 'appsettings', 'list') + $target +
        @('--query', "[?name=='$setting'].{name:name,value:value}", '--output', 'json', '--only-show-errors')
    $selected = Invoke-GrantAz $arguments
    try {
        $rows = @($selected | ConvertFrom-Json)
        if ($rows.Count -gt 1) { throw 'Unexpected grant settings.' }
        if ($rows.Count -eq 0) { return @() }
        if ($rows[0].name -ne $setting -or $rows[0].value -isnot [string]) { throw 'Unexpected grant settings.' }
        return @(ConvertTo-GrantIds $rows[0].value)
    } catch {
        throw 'The selected AI setting is not a valid UUID allowlist. No settings were changed.'
    }
}

$existing = @(Read-SelectedGrant)
if ($Operation -eq 'List') {
    [pscustomobject]@{ Setting = $setting; Ids = $existing } | ConvertTo-Json -Compress
    return
}

$updated = @(if ($Operation -eq 'Add') {
    $existing + $Id | Sort-Object -Unique
} else {
    $existing | Where-Object { $_ -ne $Id }
})
if ($updated.Count -gt 1000) { throw 'An AI allowlist may contain at most 1000 UUIDs.' }
$value = $updated -join ','
if ($value -eq ($existing -join ',')) {
    Write-Output 'The requested grant state is already present; no settings changed.'
    return
}

if ($PSCmdlet.ShouldProcess("$SubscriptionId/$ResourceGroup/$FunctionApp", "$Operation $Id in $setting")) {
    # `set --settings` merges this single named setting; never submit a replacement settings document.
    $arguments = @('functionapp', 'config', 'appsettings', 'set') + $target +
        @('--settings', "$setting=$value", '--output', 'none', '--only-show-errors')
    $null = Invoke-GrantAz $arguments
    $verified = @(Read-SelectedGrant)
    if (($verified -join ',') -ne $value) {
        throw 'The grant setting changed concurrently or could not be verified. Serialize operator updates and inspect only the selected allowlist.'
    }
    Write-Output "$setting updated and verified. Function configuration propagation/restart determines when the change takes effect."
}
