// What `mac.rs` asks of Syphon (`vendor/README.md`), as plain C calls. The
// frames go over the processor's memory: they come from a pipe and go into
// one. Everything here is called on the program's main thread.

#import <Cocoa/Cocoa.h>
#import <IOSurface/IOSurface.h>
#import <Syphon/SyphonServerDirectory.h>
#import <Syphon/SyphonSubclassing.h>
#import <stdbool.h>
#import <stdint.h>

/// The program others see our pictures come from.
static NSString *const kApp = @"Openjammer";

/// Sends pictures, under the name of Openjammer and not of this helper.
@interface OJSyphonServer : SyphonServerBase
@end

@implementation OJSyphonServer
- (NSDictionary<NSString *, id<NSCoding>> *)serverDescription {
    NSMutableDictionary *said = [[super serverDescription] mutableCopy];
    said[SyphonServerDescriptionAppNameKey] = kApp;
    return said;
}
@end

@interface OJSyphonClient : SyphonClientBase
/// Whether a frame was given yet: one that stood there before we came is new
/// to us, though its maker sends no other.
@property BOOL given;
@end

@implementation OJSyphonClient
@end

/// Let the system's notices come in, for at most so long.
void oj_mac_turn(double seconds) {
    @autoreleasepool {
        if (CFRunLoopRunInMode(kCFRunLoopDefaultMode, seconds, true) == kCFRunLoopRunFinished) {
            [NSThread sleepForTimeInterval:seconds];
        }
    }
}

/// Tell every picture other programs send: its id, its program and its name.
void oj_syphon_sources(void (*tell)(void *, const char *, const char *, const char *), void *to) {
    @autoreleasepool {
        for (NSDictionary *server in [SyphonServerDirectory sharedDirectory].servers) {
            NSString *uuid = server[SyphonServerDescriptionUUIDKey];
            NSString *app = server[SyphonServerDescriptionAppNameKey] ?: @"";
            NSString *name = server[SyphonServerDescriptionNameKey] ?: @"";
            if (uuid) {
                tell(to, uuid.UTF8String, app.UTF8String, name.UTF8String);
            }
        }
    }
}

/// Receive from the source with this id. Null when it is gone.
void *oj_syphon_take(const char *uuid) {
    @autoreleasepool {
        NSString *wanted = @(uuid);
        for (NSDictionary *server in [SyphonServerDirectory sharedDirectory].servers) {
            if ([server[SyphonServerDescriptionUUIDKey] isEqualToString:wanted]) {
                OJSyphonClient *client = [[OJSyphonClient alloc] initWithServerDescription:server
                                                                                   options:nil
                                                                           newFrameHandler:nil];
                return client ? (void *)CFBridgingRetain(client) : NULL;
            }
        }
        return NULL;
    }
}

/// Give the newest frame when it was not given yet: its pixels (blue, green,
/// red, alpha, the lowest row first), the bytes of a row, and its size.
/// 1 when one was given, 0 when none is new, -1 when the source is gone, and
/// -2 when its pixels are not of that kind.
int oj_syphon_next(void *from,
                   void (*give)(void *, const uint8_t *, size_t, uint32_t, uint32_t),
                   void *to) {
    @autoreleasepool {
        OJSyphonClient *client = (__bridge OJSyphonClient *)from;
        if (!client.isValid) {
            return -1;
        }
        if (client.given && !client.hasNewFrame) {
            return 0;
        }
        IOSurfaceRef surface = [client newSurface];
        if (!surface) {
            return 0;
        }
        int gave = 0;
        if (IOSurfaceGetPixelFormat(surface) != kCVPixelFormatType_32BGRA) {
            gave = -2;
        } else if (IOSurfaceLock(surface, kIOSurfaceLockReadOnly, NULL) == kIOReturnSuccess) {
            give(to, IOSurfaceGetBaseAddress(surface), IOSurfaceGetBytesPerRow(surface),
                 (uint32_t)IOSurfaceGetWidth(surface), (uint32_t)IOSurfaceGetHeight(surface));
            IOSurfaceUnlock(surface, kIOSurfaceLockReadOnly, NULL);
            client.given = YES;
            gave = 1;
        }
        CFRelease(surface);
        return gave;
    }
}

void oj_syphon_leave(void *from) {
    @autoreleasepool {
        OJSyphonClient *client = CFBridgingRelease(from);
        [client stop];
    }
}

/// Send pictures under a name. Null when Syphon cannot.
void *oj_syphon_offer(const char *name) {
    @autoreleasepool {
        OJSyphonServer *server = [[OJSyphonServer alloc] initWithName:@(name) options:nil];
        return server ? (void *)CFBridgingRetain(server) : NULL;
    }
}

/// Send a frame of this size, which `fill` writes: into these bytes, so many
/// a row, laid out as [`oj_syphon_next`] gives them.
bool oj_syphon_send(void *by, uint32_t width, uint32_t height,
                    void (*fill)(void *, uint8_t *, size_t), void *from) {
    @autoreleasepool {
        OJSyphonServer *server = (__bridge OJSyphonServer *)by;
        IOSurfaceRef surface = [server newSurfaceForWidth:width height:height options:nil];
        if (!surface) {
            return false;
        }
        bool locked = IOSurfaceLock(surface, 0, NULL) == kIOReturnSuccess;
        if (locked) {
            fill(from, IOSurfaceGetBaseAddress(surface), IOSurfaceGetBytesPerRow(surface));
            IOSurfaceUnlock(surface, 0, NULL);
            [server publish];
        }
        CFRelease(surface);
        return locked;
    }
}

/// Whether a program receives what is sent.
bool oj_syphon_seen(void *by) {
    @autoreleasepool {
        return ((__bridge OJSyphonServer *)by).hasClients;
    }
}

void oj_syphon_close(void *by) {
    @autoreleasepool {
        OJSyphonServer *server = CFBridgingRelease(by);
        [server stop];
    }
}
