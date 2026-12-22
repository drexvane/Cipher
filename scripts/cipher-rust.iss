[Setup]
AppId={{B03779CB-9544-478F-8E7A-8E4BB1F7090B}
AppName=Cipher Rust
AppVersion=0.1.0
AppPublisher=Cipher
DefaultDirName={localappdata}\Programs\Cipher Rust
DisableProgramGroupPage=yes
PrivilegesRequired=lowest
ArchitecturesAllowed=x64compatible
SetupIconFile=..\cipher-ui\cipher.ico
UninstallDisplayIcon={app}\Cipher.exe
OutputDir=..\dist
OutputBaseFilename=Cipher-Rust-Windows-Setup
Compression=lzma2
SolidCompression=yes

[Files]
Source: "..\dist\Cipher-Rust\*"; DestDir: "{app}"; Flags: ignoreversion recursesubdirs createallsubdirs

[Icons]
Name: "{userprograms}\Cipher Rust"; Filename: "{app}\Cipher.exe"

[Run]
Filename: "{app}\Cipher.exe"; Description: "Open Cipher Rust"; Flags: nowait postinstall skipifsilent
