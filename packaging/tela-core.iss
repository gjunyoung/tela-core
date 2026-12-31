; Inno Setup 6 script for the Tela Core offline full Windows installer.
; Per-user install (no UAC/admin), never touches user model/config/output files
; during uninstall, and blocks protected Program Files target directories.

#ifndef CoreVersion
  #define CoreVersion "0.5.1"
#endif
#ifndef AppDir
  #error AppDir must point to the assembled offline staging directory
#endif
#ifndef OutputDir
  #define OutputDir "..\dist"
#endif
#ifndef SetupIconFile
  #define SetupIconFile "..\ui\windows\runner\resources\app_icon.ico"
#endif

#define MyAppName "Tela Core"
#define MyAppURL "https://github.com/gjunyoung/tela-core"

[Setup]
AppId={{A7F4D8E2-6B1C-4E3A-9D2B-0F5E7C9B3A11}
AppName={#MyAppName}
AppVersion={#CoreVersion}
AppVerName=Tela Core {#CoreVersion}
AppPublisher=gjunyoung
AppPublisherURL={#MyAppURL}
AppSupportURL={#MyAppURL}
AppUpdatesURL={#MyAppURL}
AppMutex=Local\TelaCore.DesktopInstaller
PrivilegesRequired=lowest
DefaultDirName={localappdata}\Programs\Tela Core
DefaultGroupName=Tela Core
DisableProgramGroupPage=yes
AllowNoIcons=yes
OutputDir={#OutputDir}
OutputBaseFilename=TelaCore-Setup-v{#CoreVersion}-win64-offline
SetupIconFile={#SetupIconFile}
LicenseFile={#AppDir}\LICENSE
UninstallDisplayName=Tela Core
UninstallDisplayIcon={app}\Tela Core.exe
Compression=lzma2/fast
SolidCompression=yes
WizardStyle=modern
ShowLanguageDialog=no
LanguageDetectionMethod=uilanguage
CloseApplications=yes
RestartApplications=no
ChangesAssociations=no
VersionInfoCompany=gjunyoung
VersionInfoDescription=Tela Core offline installer (includes Tela engine)
VersionInfoProductName=Tela Core
VersionInfoVersion={#CoreVersion}.0

[Languages]
Name: "english"; MessagesFile: "compiler:Default.isl"
Name: "chinesesimplified"; MessagesFile: "compiler:Languages\ChineseSimplified.isl"

[Tasks]
Name: "desktopicon"; Description: "{cm:CreateDesktopIcon}"; GroupDescription: "{cm:AdditionalIcons}"; Flags: checkedonce

[Dirs]
Name: "{app}\model"; Flags: uninsneveruninstall
Name: "{app}\input"; Flags: uninsneveruninstall
Name: "{app}\output"; Flags: uninsneveruninstall
Name: "{app}\cache"; Flags: uninsneveruninstall

[Files]
Source: "{#AppDir}\*"; DestDir: "{app}"; Flags: ignoreversion recursesubdirs createallsubdirs; Excludes: "config.json,installed.ini,core-data,cache,input,output,*.log"

[Icons]
Name: "{group}\Tela Core"; Filename: "{app}\Tela Core.exe"
Name: "{autodesktop}\Tela Core"; Filename: "{app}\Tela Core.exe"; Tasks: desktopicon

; Intentionally NO [UninstallDelete] entries: uninstall removes only files
; installed by setup (plus empty directories). User files such as config.json,
; core-data\, model\, input\, output\ and cache\ are left untouched.

[Code]
function NextButtonClick(CurPageID: Integer): Boolean;
var
  TargetDir: String;
begin
  Result := True;
  if CurPageID = wpSelectDir then
  begin
    TargetDir := Lowercase(WizardDirValue());
    if (Pos('program files', TargetDir) > 0) then
    begin
      MsgBox('Tela Core 会在安装目录内读写配置、模型与缓存文件。安装到 Program Files 需要管理员权限且后续写入会失败，请选择普通可写目录（例如 D:\TelaCore 或默认的 %LocalAppData%\Programs\Tela Core）。', mbError, MB_OK);
      Result := False;
    end;
  end;
end;

procedure CurStepChanged(CurInstallStep: TSetupStep);
var
  MarkerPath: String;
begin
  if CurInstallStep = ssPostInstall then
  begin
    { Marks this folder as an installer-owned instance so GUI/Core default to
      the private portable <installDir>\config.json instead of ~/.tela/core. }
    MarkerPath := ExpandConstant('{app}\installed.ini');
    SaveStringToFile(MarkerPath, '[TelaCore]' + #13#10 + 'mode=portable' + #13#10, False);
  end;
end;

procedure CurUninstallStepChanged(CurUninstallStep: TUninstallStep);
var
  RunValue: String;
  AppExeLower: String;
begin
  if CurUninstallStep = usUninstall then
  begin
    DeleteFile(ExpandConstant('{app}\installed.ini'));
    if RegQueryStringValue(HKCU, 'Software\Microsoft\Windows\CurrentVersion\Run', 'TelaCore', RunValue) then
    begin
      AppExeLower := Lowercase(ExpandConstant('{app}\Tela Core.exe'));
      if Pos(AppExeLower, Lowercase(RunValue)) > 0 then
        RegDeleteValue(HKCU, 'Software\Microsoft\Windows\CurrentVersion\Run', 'TelaCore');
    end;
  end;
end;
