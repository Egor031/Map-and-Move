$ErrorActionPreference = 'Stop'

$gitDirectory = git rev-parse --path-format=absolute --git-common-dir
if ($LASTEXITCODE -ne 0) {
    exit 1
}

$lockPath = Join-Path $gitDirectory 'mm-automation.lock'
try {
    $lock = [System.IO.File]::Open($lockPath, 'OpenOrCreate', 'ReadWrite', 'None')
} catch [System.IO.IOException] {
    $errorCode = $_.Exception.HResult -band 0xffff
    if ($errorCode -in 32, 33) {
        Write-Output 'BUSY'
        exit 2
    }
    throw
}

try {
    Write-Output 'LOCKED'
    [void] [Console]::ReadLine()
} finally {
    $lock.Dispose()
}
