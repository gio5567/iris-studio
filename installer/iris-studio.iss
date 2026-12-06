; Installatieprogramma van Iris Studio (Inno Setup).
; Wordt gebouwd door scripts/build-desktop.ts; de programmamap moet dan al
; klaarstaan in release\Iris Studio.

#define AppName "Iris Studio"
; De versie komt van scripts/build-desktop.ts (uit package.json).
#ifndef AppVersion
  #define AppVersion "0.0.0"
#endif
#define AppExe "Iris Studio.exe"

[Setup]
AppId={{6E0B5D0C-6B1B-4C7B-9A53-1D5A1F4E7C21}
AppName={#AppName}
AppVersion={#AppVersion}
AppVerName={#AppName}
AppPublisher={#AppName}
; Alleen voor deze gebruiker installeren: dan vraagt Windows niet om een
; beheerderswachtwoord.
PrivilegesRequired=lowest
DefaultDirName={autopf}\{#AppName}
DisableProgramGroupPage=yes
DisableDirPage=no
DisableWelcomePage=no
AllowNoIcons=yes
OutputDir=..\release
OutputBaseFilename=Iris Studio installeren
SetupIconFile=..\desktop\iris.ico
UninstallDisplayIcon={app}\{#AppExe}
UninstallDisplayName={#AppName}
Compression=lzma2/max
SolidCompression=yes
WizardStyle=modern
ArchitecturesAllowed=x64compatible
ArchitecturesInstallIn64BitMode=x64compatible
CloseApplications=yes
ShowLanguageDialog=no

[Languages]
Name: "nl"; MessagesFile: "compiler:Languages\Dutch.isl"

[Tasks]
Name: "desktopicon"; Description: "Pictogram op het &bureaublad zetten"; GroupDescription: "Waar wilt u Iris Studio kunnen starten?"
Name: "startmenu"; Description: "Iris Studio in het &startmenu zetten"; GroupDescription: "Waar wilt u Iris Studio kunnen starten?"

[Files]
Source: "..\release\Iris Studio\*"; DestDir: "{app}"; Flags: recursesubdirs createallsubdirs ignoreversion

[Icons]
Name: "{autodesktop}\{#AppName}"; Filename: "{app}\{#AppExe}"; WorkingDir: "{app}"; Tasks: desktopicon
Name: "{autoprograms}\{#AppName}"; Filename: "{app}\{#AppExe}"; WorkingDir: "{app}"; Tasks: startmenu

[Run]
Filename: "{app}\{#AppExe}"; Description: "Iris Studio nu starten"; Flags: nowait postinstall skipifsilent
; Bijwerken vanuit het programma zelf (desktop/update.cjs): daarna meteen weer starten.
Filename: "{app}\{#AppExe}"; Flags: nowait; Check: IsUpdate

[Code]
function IsUpdate: Boolean;
begin
  Result := ExpandConstant('{param:UPDATE|0}') = '1';
end;

// Kan dit bestand worden overschreven? Zolang het programma nog draait niet.
function IsFree(const FileName: String): Boolean;
var
  S: TFileStream;
begin
  Result := True;
  if not FileExists(FileName) then exit;
  try
    S := TFileStream.Create(FileName, fmOpenReadWrite or fmShareExclusive);
    S.Free;
  except
    Result := False;
  end;
end;

// Bij bijwerken vanuit het programma: wachten tot het programma zelf is
// afgesloten (hooguit een halve minuut), anders kunnen de bestanden niet
// worden vervangen.
function PrepareToInstall(var NeedsRestart: Boolean): String;
var
  I: Integer;
begin
  Result := '';
  if not IsUpdate then exit;
  for I := 1 to 60 do
  begin
    if IsFree(ExpandConstant('{app}\{#AppExe}')) and IsFree(ExpandConstant('{app}\resources\app.asar')) then exit;
    Sleep(500);
  end;
  Result := 'Iris Studio is nog geopend. Sluit het programma en probeer het opnieuw.';
end;
