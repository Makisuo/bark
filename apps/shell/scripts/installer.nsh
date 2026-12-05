; Registers Bark as a web browser on Windows, so Settings > Default apps lists it from the start: the
; keys `src/default-browser.ts` writes again for the user when they ask Bark to be the default. electron-
; builder's NSIS installer includes this (`package.ts`); SHCTX is HKCU for a per-user install and HKLM for
; one for every user.

!macro barkRegisterBrowser ROOT
	WriteRegStr ${ROOT} "Software\Clients\StartMenuInternet\Bark" "" "Bark"
	WriteRegStr ${ROOT} "Software\Clients\StartMenuInternet\Bark\Capabilities" "ApplicationName" "Bark"
	WriteRegStr ${ROOT} "Software\Clients\StartMenuInternet\Bark\Capabilities" "ApplicationDescription" "A Chromium browser in the spirit of Arc"
	WriteRegStr ${ROOT} "Software\Clients\StartMenuInternet\Bark\Capabilities" "ApplicationIcon" "$INSTDIR\${APP_EXECUTABLE_FILENAME},0"
	WriteRegStr ${ROOT} "Software\Clients\StartMenuInternet\Bark\Capabilities\StartMenu" "StartMenuInternet" "Bark"
	WriteRegStr ${ROOT} "Software\Clients\StartMenuInternet\Bark\Capabilities\URLAssociations" "http" "BarkURL"
	WriteRegStr ${ROOT} "Software\Clients\StartMenuInternet\Bark\Capabilities\URLAssociations" "https" "BarkURL"
	WriteRegStr ${ROOT} "Software\Clients\StartMenuInternet\Bark\DefaultIcon" "" "$INSTDIR\${APP_EXECUTABLE_FILENAME},0"
	WriteRegStr ${ROOT} "Software\Clients\StartMenuInternet\Bark\shell\open\command" "" '"$INSTDIR\${APP_EXECUTABLE_FILENAME}"'
	WriteRegStr ${ROOT} "Software\Classes\BarkURL" "" "Bark URL"
	WriteRegStr ${ROOT} "Software\Classes\BarkURL" "URL Protocol" ""
	WriteRegStr ${ROOT} "Software\Classes\BarkURL\DefaultIcon" "" "$INSTDIR\${APP_EXECUTABLE_FILENAME},0"
	WriteRegStr ${ROOT} "Software\Classes\BarkURL\shell\open\command" "" '"$INSTDIR\${APP_EXECUTABLE_FILENAME}" -- "%1"'
	WriteRegStr ${ROOT} "Software\RegisteredApplications" "Bark" "Software\Clients\StartMenuInternet\Bark\Capabilities"
!macroend

!macro barkForgetBrowser ROOT
	DeleteRegValue ${ROOT} "Software\RegisteredApplications" "Bark"
	DeleteRegKey ${ROOT} "Software\Clients\StartMenuInternet\Bark"
	DeleteRegKey ${ROOT} "Software\Classes\BarkURL"
!macroend

!macro customInstall
	!insertmacro barkRegisterBrowser SHCTX
	; Tells the shell its associations changed, so Default apps sees Bark at once.
	System::Call 'shell32::SHChangeNotify(i 0x08000000, i 0, i 0, i 0)'
!macroend

!macro customUnInstall
	; An update uninstalls the version before it, and installs the keys again after.
	${ifNot} ${isUpdated}
		!insertmacro barkForgetBrowser SHCTX
		; What Bark wrote for this user when asked to be the default (`default-browser.ts`).
		!insertmacro barkForgetBrowser HKCU
		System::Call 'shell32::SHChangeNotify(i 0x08000000, i 0, i 0, i 0)'
	${endIf}
!macroend
