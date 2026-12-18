$r = Invoke-CimMethod -ClassName Win32_Process -MethodName Create -Arguments @{ CommandLine = 'powershell.exe -NoProfile -ExecutionPolicy Bypass -WindowStyle Hidden -File E:\Eureka\_stop8080.ps1' }
"spawned ReturnValue=$($r.ReturnValue) ProcessId=$($r.ProcessId)"
