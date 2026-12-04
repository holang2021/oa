param([string]$Day, [switch]$SelfTest)
$ErrorActionPreference = 'Stop'
$zone = [TimeZoneInfo]::FindSystemTimeZoneById('China Standard Time')
$culture = [Globalization.CultureInfo]::InvariantCulture

function Get-RunStatus($slot, $now, $last, $state, $result) {
    if ($now -lt $slot) { return 'BEFORE_SLOT' }
    if ($state -in @('Running', 'Queued')) { return 'IN_PROGRESS' }
    if ($last -lt $slot -or $last -ge $slot.AddMinutes(1) -or $last -gt $now) {
        if ($now -lt $slot.AddMinutes(1)) { return 'WAIT_FOR_SLOT' }
        return 'NO_MATCHING_RUN'
    }
    if ($null -eq $result -or $result -ne 0) { return 'RUN_NOT_SUCCESSFUL' }
    return 'CHECK_BATCH'
}

function Get-BatchStatus($record, $finished, $last, $now, $file, $sidecar) {
    $name = [string]$record.backupFile
    if ($name -cnotmatch '^holang-crm-(\d{4}-\d{2}-\d{2}T\d{2}-\d{2}-\d{2}-\d{3}Z)\.db$') { return 'INCOMPLETE_BATCH' }
    $created = [DateTimeOffset]::ParseExact($Matches[1], "yyyy-MM-dd'T'HH-mm-ss-fff'Z'", $culture, [Globalization.DateTimeStyles]::AssumeUniversal)
    if ($created -lt $last -or $created -ge $last.AddMinutes(1) -or $finished -lt $created -or $finished -gt $now) { return 'TIMES_DO_NOT_MATCH' }
    if ($null -eq $file -or $file.Name -cne $name -or $file.Length -le 0 -or
        $file.LastWriteTimeUtc -lt $created.UtcDateTime.AddSeconds(-1) -or $file.LastWriteTimeUtc -gt $finished.UtcDateTime.AddSeconds(1)) { return 'FILE_NOT_MATCHED' }
    if ($record.sha256 -cnotmatch '^[0-9a-f]{64}$' -or $sidecar -cne ($record.sha256 + '  ' + $name)) { return 'DIGEST_NOT_MATCHED' }
    $fk = $record.verifyRestore.foreignKeys
    if ($record.ok -isnot [bool] -or !$record.ok -or $record.verifyRestore.integrity -cne 'ok' -or
        ($fk -isnot [int] -and $fk -isnot [long]) -or $fk -ne 0) { return 'RESTORE_NOT_VERIFIED' }
    return 'BATCH_MATCHED_CHECK_TRIGGER'
}

function Get-PlainItem([string]$path, [bool]$directory) {
    $item = Get-Item -LiteralPath $path -Force
    if ($item.PSIsContainer -ne $directory -or ($item.Attributes -band [IO.FileAttributes]::ReparsePoint)) {
        throw 'Unexpected file type or reparse point.'
    }
    return $item
}

if ($SelfTest) {
    $slot = [DateTimeOffset]::Parse('2026-12-03T21:00:00+08:00')
    $last = $slot.AddSeconds(1)
    $now = $slot.AddMinutes(3)
    $finished = $last.AddSeconds(2)
    $record = @{ ok = $true; sha256 = ('a' * 64); backupFile = 'holang-crm-2026-12-03T13-00-02-000Z.db'; verifyRestore = @{ integrity = 'ok'; foreignKeys = 0 } }
    $file = @{ Name = $record.backupFile; Length = 100; LastWriteTimeUtc = $finished.UtcDateTime }
    $side = $record.sha256 + '  ' + $record.backupFile
    function Compare-Status($expected, $actual) { if ($actual -cne $expected) { throw "Expected $expected; got $actual" } }
    Compare-Status 'BEFORE_SLOT' (Get-RunStatus $slot $slot.AddMinutes(-1) $last 'Ready' 0)
    Compare-Status 'WAIT_FOR_SLOT' (Get-RunStatus $slot $slot.AddSeconds(10) $slot.AddDays(-1) 'Ready' 0)
    Compare-Status 'NO_MATCHING_RUN' (Get-RunStatus $slot $now $slot.AddDays(-1) 'Ready' 0)
    Compare-Status 'IN_PROGRESS' (Get-RunStatus $slot $now $last 'Running' 0)
    Compare-Status 'RUN_NOT_SUCCESSFUL' (Get-RunStatus $slot $now $last 'Ready' 1)
    Compare-Status 'CHECK_BATCH' (Get-RunStatus $slot $now $last 'Ready' 0)
    Compare-Status 'BATCH_MATCHED_CHECK_TRIGGER' (Get-BatchStatus $record $finished $last $now $file $side)
    Compare-Status 'TIMES_DO_NOT_MATCH' (Get-BatchStatus $record $finished.AddDays(-1) $last $now $file $side)
    Compare-Status 'FILE_NOT_MATCHED' (Get-BatchStatus $record $finished $last $now $null $side)
    Compare-Status 'DIGEST_NOT_MATCHED' (Get-BatchStatus $record $finished $last $now $file '')
    Compare-Status 'DIGEST_NOT_MATCHED' (Get-BatchStatus $record $finished $last $now $file ($record.sha256 + '  another.db'))
    $file.LastWriteTimeUtc = $finished.AddDays(-1).UtcDateTime
    Compare-Status 'FILE_NOT_MATCHED' (Get-BatchStatus $record $finished $last $now $file $side)
    $file.LastWriteTimeUtc = $finished.UtcDateTime
    $record.verifyRestore.integrity = 'not ok'
    Compare-Status 'RESTORE_NOT_VERIFIED' (Get-BatchStatus $record $finished $last $now $file $side)
    $record.verifyRestore.integrity = 'ok'
    $record.verifyRestore.foreignKeys = 1
    Compare-Status 'RESTORE_NOT_VERIFIED' (Get-BatchStatus $record $finished $last $now $file $side)
    $record.verifyRestore.foreignKeys = $null
    Compare-Status 'RESTORE_NOT_VERIFIED' (Get-BatchStatus $record $finished $last $now $file $side)
    'PASS: 15 synthetic checks; no scheduler or runtime access.'
    return
}

try {
    $now = [DateTimeOffset]::UtcNow
    if (!$Day) { $Day = [TimeZoneInfo]::ConvertTime($now, $zone).ToString('yyyy-MM-dd') }
    $slot = [DateTimeOffset]::ParseExact($Day + 'T21:00:00+08:00', "yyyy-MM-dd'T'HH:mm:sszzz", $culture)
    $status = 'BEFORE_SLOT'
    if ($now -ge $slot) {
        $task = Get-ScheduledTask -TaskPath '\' -TaskName 'HOLANG_OA_DailyBackup'
        $info = $task | Get-ScheduledTaskInfo
        $last = [DateTimeOffset]$info.LastRunTime
        $status = Get-RunStatus $slot $now $last ([string]$task.State) $info.LastTaskResult
        if ($status -eq 'CHECK_BATCH') {
            $root = Get-PlainItem 'F:\HOLANG_OA_RUNTIME' $true
            $logs = Get-PlainItem (Join-Path $root.FullName 'logs') $true
            $backups = Get-PlainItem (Join-Path $root.FullName 'backups') $true
            $log = Get-PlainItem (Join-Path $logs.FullName 'backup.log') $false
            $line = Get-Content -LiteralPath $log.FullName -Encoding utf8 -Tail 1
            $record = $line | ConvertFrom-Json
            if ($line -cnotmatch '"timestamp"\s*:\s*"(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z)"') { throw 'Invalid timestamp' }
            $finished = [DateTimeOffset]::Parse($Matches[1], $culture)
            if ($record.backupFile -cnotmatch '^holang-crm-\d{4}-\d{2}-\d{2}T\d{2}-\d{2}-\d{2}-\d{3}Z\.db$') { throw 'Unexpected filename' }
            $file = Get-PlainItem (Join-Path $backups.FullName $record.backupFile) $false
            $side = Get-PlainItem ($file.FullName + '.sha256') $false
            $digestLine = (Get-Content -LiteralPath $side.FullName -Raw -Encoding ascii).TrimEnd([char[]]"`r`n")
            $status = Get-BatchStatus $record $finished $last $now $file $digestLine
        }
    }
    [pscustomobject]@{ day = $Day; status = $status } | ConvertTo-Json -Compress
} catch {
    [pscustomobject]@{ status = 'EVIDENCE_UNAVAILABLE' } | ConvertTo-Json -Compress
    exit 1
}
