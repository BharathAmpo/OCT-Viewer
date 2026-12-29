[Setup]
AppId=OCTViewerBackend
AppName=OCT Viewer Backend
AppVersion=0.1.0
DefaultDirName={localappdata}\Programs\OCT Viewer Backend
DefaultGroupName=OCT Viewer Backend
DisableProgramGroupPage=yes
PrivilegesRequired=lowest
ArchitecturesAllowed=x64compatible
ArchitecturesInstallIn64BitMode=x64compatible
OutputDir=..\installers
OutputBaseFilename=OCT-Viewer-Backend-Windows-x64
Compression=lzma2
SolidCompression=yes

[Files]
Source: "..\dist\oct-backend\*"; DestDir: "{app}"; Flags: ignoreversion recursesubdirs createallsubdirs

[Icons]
Name: "{group}\Start OCT Viewer"; Filename: "{app}\oct-backend.exe"; WorkingDir: "{app}"
Name: "{autodesktop}\Start OCT Viewer"; Filename: "{app}\oct-backend.exe"; WorkingDir: "{app}"

[Run]
Filename: "{app}\oct-backend.exe"; Description: "Start OCT Viewer"; Flags: nowait postinstall skipifsilent
