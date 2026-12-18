$log = "E:\Eureka\_stop8080.log"
"start $(Get-Date -Format o)" | Out-File -FilePath $log -Encoding utf8
Start-Sleep -Seconds 4
for ($round = 1; $round -le 3; $round++) {
  $targets = @()
  $targets += Get-CimInstance Win32_Process -Filter "Name='eureka.exe'" | ForEach-Object { $_.ProcessId }
  $targets += Get-CimInstance Win32_Process -Filter "Name='node.exe'" | Where-Object { $_.CommandLine -match 'Eureka\\resources\\node' } | ForEach-Object { $_.ProcessId }
  foreach ($t in ($targets | Sort-Object -Unique)) {
    Stop-Process -Id $t -Force -ErrorAction SilentlyContinue
    "round $round killed pid $t" | Out-File -FilePath $log -Append -Encoding utf8
  }
  Start-Sleep -Seconds 2
}
$c = Get-NetTCPConnection -LocalPort 8080 -State Listen -ErrorAction SilentlyContinue
if ($c) { "RESULT: still listening pid=$($c.OwningProcess)" | Out-File -FilePath $log -Append -Encoding utf8 }
else { "RESULT: 8080 released" | Out-File -FilePath $log -Append -Encoding utf8 }
$left = Get-Process eureka -ErrorAction SilentlyContinue
if ($left) { "eureka left: $($left.Id -join ',')" | Out-File -FilePath $log -Append -Encoding utf8 } else { "eureka left: none" | Out-File -FilePath $log -Append -Encoding utf8 }
"done $(Get-Date -Format o)" | Out-File -FilePath $log -Append -Encoding utf8
