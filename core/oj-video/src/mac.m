// What `mac.rs` asks of macOS's cameras and of Syphon (`vendor/README.md`),
// as plain C calls. The frames go over the processor's memory: they come from
// a pipe and go into one. Everything here is called on the program's main
// thread.

#import <AVFoundation/AVFoundation.h>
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

/// A camera that is open: what it sees comes on a queue of its own, and the
/// newest is kept.
@interface OJCamera : NSObject <AVCaptureVideoDataOutputSampleBufferDelegate>
@property(readonly) AVCaptureDevice *device;
- (instancetype)initWithDevice:(AVCaptureDevice *)device format:(NSUInteger)format;
- (CVPixelBufferRef)takeNewest CF_RETURNS_RETAINED;
- (void)stop;
@end

@implementation OJCamera {
    AVCaptureSession *_session;
    CVPixelBufferRef _newest;
}

- (instancetype)initWithDevice:(AVCaptureDevice *)device format:(NSUInteger)format {
    self = [super init];
    if (!self) {
        return nil;
    }
    _device = device;
    _session = [[AVCaptureSession alloc] init];
    AVCaptureDeviceInput *input = [AVCaptureDeviceInput deviceInputWithDevice:device error:NULL];
    AVCaptureVideoDataOutput *output = [[AVCaptureVideoDataOutput alloc] init];
    if (!input || ![_session canAddInput:input] || ![_session canAddOutput:output]) {
        return nil;
    }
    [_session addInput:input];
    [_session addOutput:output];
    output.videoSettings =
        @{(id)kCVPixelBufferPixelFormatTypeKey : @(kCVPixelFormatType_32BGRA)};
    output.alwaysDiscardsLateVideoFrames = YES;
    [output setSampleBufferDelegate:self
                              queue:dispatch_queue_create("openjammer.camera",
                                                          DISPATCH_QUEUE_SERIAL)];
    // The session chooses a format of its own as it starts, unless the device
    // is locked meanwhile.
    BOOL locked = [device lockForConfiguration:NULL];
    if (locked && format < device.formats.count) {
        device.activeFormat = device.formats[format];
    }
    [_session startRunning];
    if (locked) {
        [device unlockForConfiguration];
    }
    return _session.running ? self : nil;
}

- (void)captureOutput:(AVCaptureOutput *)output
    didOutputSampleBuffer:(CMSampleBufferRef)sample
           fromConnection:(AVCaptureConnection *)connection {
    CVPixelBufferRef frame = CMSampleBufferGetImageBuffer(sample);
    if (!frame) {
        return;
    }
    @synchronized(self) {
        CVPixelBufferRelease(_newest);
        _newest = CVPixelBufferRetain(frame);
    }
}

- (CVPixelBufferRef)takeNewest {
    @synchronized(self) {
        CVPixelBufferRef frame = _newest;
        _newest = NULL;
        return frame;
    }
}

- (void)stop {
    [_session stopRunning];
}

- (void)dealloc {
    CVPixelBufferRelease(_newest);
}
@end

static NSArray<AVCaptureDevice *> *cameras(void) {
    NSMutableArray *kinds = [@[ AVCaptureDeviceTypeBuiltInWideAngleCamera ] mutableCopy];
    if (@available(macOS 14.0, *)) {
        [kinds addObject:AVCaptureDeviceTypeExternal];
        [kinds addObject:AVCaptureDeviceTypeContinuityCamera];
    } else {
#pragma clang diagnostic push
#pragma clang diagnostic ignored "-Wdeprecated-declarations"
        [kinds addObject:AVCaptureDeviceTypeExternalUnknown];
#pragma clang diagnostic pop
    }
    return [AVCaptureDeviceDiscoverySession
               discoverySessionWithDeviceTypes:kinds
                                     mediaType:AVMediaTypeVideo
                                      position:AVCaptureDevicePositionUnspecified]
        .devices;
}

/// Tell every camera: its id and its name.
void oj_mac_cameras(void (*tell)(void *, const char *, const char *, const char *), void *to) {
    @autoreleasepool {
        for (AVCaptureDevice *camera in cameras()) {
            tell(to, camera.uniqueID.UTF8String, "", camera.localizedName.UTF8String);
        }
    }
}

/// Tell each format of the camera with this id: its number, its size, and how
/// many frames a second at most. False when there is no such camera.
bool oj_mac_camera_formats(const char *id,
                           void (*tell)(void *, size_t, int32_t, int32_t, double), void *to) {
    @autoreleasepool {
        AVCaptureDevice *camera = [AVCaptureDevice deviceWithUniqueID:@(id)];
        [camera.formats enumerateObjectsUsingBlock:^(AVCaptureDeviceFormat *format,
                                                     NSUInteger at, BOOL *stop) {
            CMVideoDimensions size =
                CMVideoFormatDescriptionGetDimensions(format.formatDescription);
            double most = 0;
            for (AVFrameRateRange *range in format.videoSupportedFrameRateRanges) {
                most = MAX(most, range.maxFrameRate);
            }
            tell(to, at, size.width, size.height, most);
        }];
        return camera != nil;
    }
}

/// Whether the person lets this program see the cameras: 1 yes, 0 no. The
/// first time macOS asks them, and until they answer it is -1.
int oj_mac_camera_allowed(void) {
    @autoreleasepool {
        static bool asked;
        switch ([AVCaptureDevice authorizationStatusForMediaType:AVMediaTypeVideo]) {
        case AVAuthorizationStatusAuthorized:
            return 1;
        case AVAuthorizationStatusNotDetermined:
            if (!asked) {
                asked = true;
                [AVCaptureDevice requestAccessForMediaType:AVMediaTypeVideo
                                         completionHandler:^(BOOL granted) {
                                             (void)granted;
                                         }];
            }
            return -1;
        default:
            return 0;
        }
    }
}

/// Open the camera with this id, in the format of this number. Null when it
/// does not open.
void *oj_mac_camera_open(const char *id, size_t format) {
    @autoreleasepool {
        AVCaptureDevice *device = [AVCaptureDevice deviceWithUniqueID:@(id)];
        OJCamera *camera = device ? [[OJCamera alloc] initWithDevice:device format:format] : nil;
        return camera ? (void *)CFBridgingRetain(camera) : NULL;
    }
}

/// As [`oj_syphon_next`], with the highest row first.
int oj_mac_camera_next(void *from,
                       void (*give)(void *, const uint8_t *, size_t, uint32_t, uint32_t),
                       void *to) {
    @autoreleasepool {
        OJCamera *camera = (__bridge OJCamera *)from;
        if (!camera.device.connected) {
            return -1;
        }
        CVPixelBufferRef frame = [camera takeNewest];
        if (!frame) {
            return 0;
        }
        int gave = 0;
        if (CVPixelBufferLockBaseAddress(frame, kCVPixelBufferLock_ReadOnly) == kCVReturnSuccess) {
            give(to, CVPixelBufferGetBaseAddress(frame), CVPixelBufferGetBytesPerRow(frame),
                 (uint32_t)CVPixelBufferGetWidth(frame), (uint32_t)CVPixelBufferGetHeight(frame));
            CVPixelBufferUnlockBaseAddress(frame, kCVPixelBufferLock_ReadOnly);
            gave = 1;
        }
        CVPixelBufferRelease(frame);
        return gave;
    }
}

void oj_mac_camera_close(void *from) {
    @autoreleasepool {
        OJCamera *camera = CFBridgingRelease(from);
        [camera stop];
    }
}
