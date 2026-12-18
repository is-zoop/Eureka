Get-NetTCPConnection -State Listen -ErrorAction SilentlyContinue | Where-Object { $_.LocalAddress -in @('0.0.0.0','127.0.0.1','::','::1') } | Select-Object LocalAddress,LocalPort,OwningProcess | Sort-Object LocalPort | Format-Table -AutoSize
"--- node ports ---"
foreach ($pid_ in 29816,28436,29816) {
  $conns = Get-NetTCPConnection -OwningProcess $pid_ -State Listen -ErrorAction SilentlyContinue
  if ($conns) { "$pid_ -> " + (($conns | ForEach-Object { "$($_.LocalAddress):$($_.LocalPort)" }) -join ', ') }
}
