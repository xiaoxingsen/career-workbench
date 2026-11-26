param([string]$Docx = 'C:\dsh-work\word\word-final.docx')
$ErrorActionPreference = 'Stop'
$file = $Docx
$word = New-Object -ComObject Word.Application
$word.Visible = $false
$doc = $word.Documents.Open($file, $false, $true)
$doc.Repaginate()
Write-Output ("STATS pages=" + $doc.ComputeStatistics(2) + " paras=" + $doc.Paragraphs.Count)
for ($i = 1; $i -le $doc.Paragraphs.Count; $i++) {
  $r = $doc.Paragraphs($i).Range
  $page = $r.Information(3)
  $vp = $r.Information(6)
  $txt = $r.Text.Trim()
  if ($txt.Length -gt 40) { $txt = $txt.Substring(0, 40) }
  Write-Output ("P{0} y={1} [{2}] {3}" -f $page, [math]::Round($vp), $i, $txt)
}
$doc.Close($false)
$word.Quit()
