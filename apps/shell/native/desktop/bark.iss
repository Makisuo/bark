; Register Bark as a candidate. Windows owns the user's choice of default apps.
; /DCompression picks another, as CI does for an installer nobody downloads.
#ifndef Compression
#define Compression "lzma2"
#endif

[Setup]
AppId=org.barkbrowser.Bark
AppName=Bark
AppVersion={#Version}
DefaultDirName={localappdata}\Programs\Bark
PrivilegesRequired=lowest
ChangesAssociations=yes
OutputBaseFilename=Bark-{#Version}-{#Arch}
Compression={#Compression}
SolidCompression=yes
UninstallDisplayIcon={app}\Bark.exe

[Files]
Source: "{#Payload}\*"; DestDir: "{app}"; Flags: recursesubdirs ignoreversion

[Icons]
Name: "{userprograms}\Bark"; Filename: "{app}\Bark.exe"

[Registry]
Root: HKCU; Subkey: "Software\Classes\BarkURL"; ValueType: string; ValueData: "Bark URL"; Flags: uninsdeletekey
Root: HKCU; Subkey: "Software\Classes\BarkURL"; ValueType: string; ValueName: "URL Protocol"; ValueData: ""
Root: HKCU; Subkey: "Software\Classes\BarkURL\shell\open\command"; ValueType: string; ValueData: """{app}\Bark.exe"" ""%1"""
Root: HKCU; Subkey: "Software\Bark\Capabilities"; ValueType: string; ValueName: "ApplicationName"; ValueData: "Bark"; Flags: uninsdeletekey
Root: HKCU; Subkey: "Software\Bark\Capabilities"; ValueType: string; ValueName: "ApplicationDescription"; ValueData: "Bark web browser"
Root: HKCU; Subkey: "Software\Bark\Capabilities\URLAssociations"; ValueType: string; ValueName: "http"; ValueData: "BarkURL"
Root: HKCU; Subkey: "Software\Bark\Capabilities\URLAssociations"; ValueType: string; ValueName: "https"; ValueData: "BarkURL"
Root: HKCU; Subkey: "Software\RegisteredApplications"; ValueType: string; ValueName: "Bark"; ValueData: "Software\Bark\Capabilities"; Flags: uninsdeletevalue
