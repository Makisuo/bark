// The key's PIN stays in this short-lived process. The only output to Bark is a WebAuthn reply.
#import <AppKit/AppKit.h>

static NSString *site;
static NSAlert *progress;
static NSModalSession session;

static NSAlert *alert(NSString *title, NSString *message) {
    NSAlert *dialog = [NSAlert new];
    dialog.messageText = title;
    dialog.informativeText = [NSString stringWithFormat:@"%@\n\n%@", site, message];
    dialog.window.level = NSModalPanelWindowLevel;
    return dialog;
}

// Asked first, before any key is touched: a headless run (`Headless.swift`), which must not show this or
// take the person's keyboard, is answered as cancelled.
int chooseKey(const char *origin, bool create, bool other) {
    const char *headless = getenv("BARK_HEADLESS");
    if (headless && strcmp(headless, "1") == 0) return 0;
    [NSApplication sharedApplication];
    [NSApp setActivationPolicy:NSApplicationActivationPolicyAccessory];
    [NSApp finishLaunching];
    [NSApp activateIgnoringOtherApps:YES];
    site = @(origin);
    NSAlert *dialog = alert(create ? @"Create a passkey" : @"Sign in with a passkey",
                            other ? @"Choose how to continue in Bark." : @"Use your USB security key to continue in Bark.");
    [dialog addButtonWithTitle:@"Use USB Security Key"];
    if (other) [dialog addButtonWithTitle:@"Other Options"];
    [dialog addButtonWithTitle:@"Cancel"].keyEquivalent = @"\e";
    NSModalResponse result = [dialog runModal];
    if (result == NSAlertFirstButtonReturn) return 1;
    return other && result == NSAlertSecondButtonReturn ? 2 : 0;
}

static void hideProgress(void) {
    if (!progress) return;
    [NSApp endModalSession:session];
    [progress.window orderOut:nil];
    progress = nil;
}

bool waitForKey(void) {
    @autoreleasepool {
        if (!progress) {
            progress = alert(@"Touch your security key", @"Insert your USB key and touch it when it flashes.");
            [progress addButtonWithTitle:@"Cancel"].keyEquivalent = @"\e";
            [progress layout];
            [progress.window center];
            session = [NSApp beginModalSessionForWindow:progress.window];
        }
        return [NSApp runModalSession:session] == NSModalResponseContinue;
    }
}

bool readPIN(char *buffer, size_t size, int attempts) {
    hideProgress();
    NSString *message = @"Enter the PIN for your security key.";
    if (attempts >= 0)
        message = [NSString stringWithFormat:@"Incorrect PIN. Attempts remaining: %d", attempts];
    else if (attempts == -2) message = @"Incorrect PIN. Try again.";
    NSAlert *dialog = alert(@"Security key PIN", message);
    NSSecureTextField *field = [[NSSecureTextField alloc] initWithFrame:NSMakeRect(0, 0, 280, 24)];
    dialog.accessoryView = field;
    dialog.window.initialFirstResponder = field;
    [dialog addButtonWithTitle:@"Continue"];
    [dialog addButtonWithTitle:@"Cancel"].keyEquivalent = @"\e";
    if ([dialog runModal] != NSAlertFirstButtonReturn) return false;
    BOOL ok = field.stringValue.length && [field.stringValue getCString:buffer maxLength:size encoding:NSUTF8StringEncoding];
    field.stringValue = @"";
    return ok;
}

int selectAccount(const char *labels) {
    hideProgress();
    NSAlert *dialog = alert(@"Choose an account", @"These passkeys are saved on your security key.");
    NSPopUpButton *menu = [[NSPopUpButton alloc] initWithFrame:NSMakeRect(0, 0, 280, 26)];
    for (NSString *label in [NSJSONSerialization JSONObjectWithData:[@(labels) dataUsingEncoding:NSUTF8StringEncoding] options:0 error:nil]) {
        [menu.menu addItemWithTitle:label action:nil keyEquivalent:@""];
    }
    [menu selectItemAtIndex:0];
    dialog.accessoryView = menu;
    [dialog addButtonWithTitle:@"Sign In"];
    [dialog addButtonWithTitle:@"Cancel"].keyEquivalent = @"\e";
    return [dialog runModal] == NSAlertFirstButtonReturn ? (int)menu.indexOfSelectedItem : -1;
}

void keyError(const char *message) {
    hideProgress();
    [alert(@"Security key unavailable", @(message)) runModal];
}
