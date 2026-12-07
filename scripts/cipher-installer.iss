#ifndef AppVersion
  #define AppVersion "0.1.0"
#endif

[Setup]
AppId={{D94228CF-997F-4286-A755-CBC46081C56A}
AppName=Cipher
AppVersion={#AppVersion}
AppPublisher=Cipher
DefaultDirName={localappdata}\Programs\Cipher
DefaultGroupName=Cipher
DisableProgramGroupPage=yes
PrivilegesRequired=lowest
ArchitecturesAllowed=x64compatible
AppMutex=Local\CipherDesktop
UninstallDisplayIcon={app}\Cipher.exe
OutputDir=..\dist
OutputBaseFilename=Cipher-{#AppVersion}-Windows-Setup
Compression=lzma2
SolidCompression=yes

[Files]
Source: "..\dist\Cipher\*"; DestDir: "{app}"; Flags: ignoreversion recursesubdirs createallsubdirs

[Icons]
Name: "{userprograms}\Cipher"; Filename: "{app}\Cipher.exe"

[Run]
Filename: "{app}\Cipher.exe"; Description: "Open Cipher"; Flags: nowait postinstall skipifsilent
