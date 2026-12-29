# The load of this PC, as one line of JSON every second, until its parent stops it:
# {"t":ms,"gpus":{"<name>":percent},"vram":{"<name>":MiB},"cpu":percent,"cores":[percent...]}
# Used by loadmon.mjs. Reads Windows' own performance counters (the ones Task Manager shows) through
# pdh.dll: PowerShell's Get-Counter took seconds a time on a busy PC, and half a core.
param([int]$Parent = 0)
$ErrorActionPreference = 'SilentlyContinue'
[Threading.Thread]::CurrentThread.CurrentCulture = [Globalization.CultureInfo]::InvariantCulture
Add-Type -TypeDefinition @'
using System;
using System.Collections.Generic;
using System.Runtime.InteropServices;
public class Counters {
  [DllImport("pdh.dll", CharSet = CharSet.Unicode)] static extern uint PdhOpenQueryW(string source, IntPtr user, out IntPtr query);
  [DllImport("pdh.dll", CharSet = CharSet.Unicode)] static extern uint PdhAddEnglishCounterW(IntPtr query, string path, IntPtr user, out IntPtr counter);
  [DllImport("pdh.dll")] static extern uint PdhCollectQueryData(IntPtr query);
  [DllImport("pdh.dll", CharSet = CharSet.Unicode)] static extern uint PdhGetFormattedCounterArrayW(IntPtr counter, uint format, ref uint size, out uint count, IntPtr buffer);
  [StructLayout(LayoutKind.Sequential)] struct Item { public IntPtr Name; public uint Status; public double Value; }
  const uint DOUBLE = 0x200, MORE_DATA = 0x800007D2;
  IntPtr query;
  public Counters() { PdhOpenQueryW(null, IntPtr.Zero, out query); }
  public IntPtr Add(string path) { IntPtr c; PdhAddEnglishCounterW(query, path, IntPtr.Zero, out c); return c; }
  public void Collect() { PdhCollectQueryData(query); }
  // Every instance there is now, new programs too. The same name can come more than once: added up.
  public Dictionary<string, double> Read(IntPtr counter) {
    var r = new Dictionary<string, double>();
    uint size = 0, count;
    if (PdhGetFormattedCounterArrayW(counter, DOUBLE, ref size, out count, IntPtr.Zero) != MORE_DATA) return r;
    IntPtr buffer = Marshal.AllocHGlobal((int)size);
    try {
      if (PdhGetFormattedCounterArrayW(counter, DOUBLE, ref size, out count, buffer) != 0) return r;
      int step = Marshal.SizeOf(typeof(Item));
      for (int i = 0; i < count; i++) {
        var item = (Item)Marshal.PtrToStructure(new IntPtr(buffer.ToInt64() + i * step), typeof(Item));
        if (item.Status > 1) continue;
        string name = Marshal.PtrToStringUni(item.Name).ToLowerInvariant();
        double before; r.TryGetValue(name, out before);
        r[name] = before + item.Value;
      }
    } finally { Marshal.FreeHGlobal(buffer); }
    return r;
  }
  // How busy each engine (drawing, copying, video) of each card is, all programs together: "luid|engine".
  public Dictionary<string, double> Engines(IntPtr counter) {
    var r = new Dictionary<string, double>();
    foreach (var e in Read(counter)) {
      if (e.Value <= 0) continue;
      string[] p = e.Key.Split('_');   // pid_1_luid_0xhigh_0xlow_phys_0_eng_3_engtype_3d
      if (p.Length < 9) continue;
      string key = p[4].Substring(2) + "|" + p[8];
      double before; r.TryGetValue(key, out before);
      r[key] = before + e.Value;
    }
    return r;
  }
}
'@

# The counters know a graphics card by a number (LUID) that changes with a restart: its name is in the registry.
$names = @{}; $size = @{}
Get-ChildItem 'HKLM:\SOFTWARE\Microsoft\DirectX' | ForEach-Object {
  $p = Get-ItemProperty $_.PSPath
  if ($p.Description -and $p.Description -notmatch 'Basic Render') {
    $names['{0:x8}' -f [int64]$p.AdapterLuid] = $p.Description
    $size[$p.Description] = [math]::Round($p.DedicatedVideoMemory / 1MB)
  }
}
(@{ cards = $size; cpu = (Get-CimInstance Win32_Processor | Select-Object -First 1).Name.Trim(); logical = [Environment]::ProcessorCount } | ConvertTo-Json -Compress)

$pdh = New-Object Counters
$engine = $pdh.Add('\GPU Engine(*)\Utilization Percentage')
$memory = $pdh.Add('\GPU Adapter Memory(*)\Dedicated Usage')
$core = $pdh.Add('\Processor Information(*)\% Processor Time')
$pdh.Collect()
$next = [DateTime]::UtcNow
while ($true) {
  $next = $next.AddSeconds(1)
  $wait = ($next - [DateTime]::UtcNow).TotalMilliseconds
  if ($wait -gt 0) { Start-Sleep -Milliseconds $wait } else { $next = [DateTime]::UtcNow }
  # Not left running when the monitor was ended the hard way.
  if ($Parent -and -not (Get-Process -Id $Parent)) { exit }
  $pdh.Collect()
  $gpus = @{}; $vram = @{}
  foreach ($card in $names.Values) { $gpus[$card] = 0 }
  # A card is as busy as its busiest engine.
  foreach ($e in $pdh.Engines($engine).GetEnumerator()) {
    $card = $names[$e.Key.Split('|')[0]]
    if ($card) { $gpus[$card] = [math]::Max($gpus[$card], [math]::Min(100, [math]::Round($e.Value))) }
  }
  foreach ($m in $pdh.Read($memory).GetEnumerator()) {
    $card = $names[$m.Key.Split('_')[2].Substring(2)]
    if ($card) { $vram[$card] = [math]::Round($m.Value / 1MB) }
  }
  # "0,3" is the fourth core; "0,_total" and "_total" are sums.
  $all = $pdh.Read($core)
  $cores = @($all.Keys | Where-Object { $_ -notmatch '_total' } | Sort-Object { [int]$_.Split(',')[0] * 1000 + [int]$_.Split(',')[1] } | ForEach-Object { [math]::Round($all[$_]) })
  if ($cores.Count) { (@{ t = [DateTimeOffset]::Now.ToUnixTimeMilliseconds(); gpus = $gpus; vram = $vram; cpu = [math]::Round($all['_total']); cores = $cores } | ConvertTo-Json -Compress) }
}
