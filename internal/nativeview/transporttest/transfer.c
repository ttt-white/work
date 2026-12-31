// Compile this and NativeTransport/transport.c with -I NativeTransport/include
// -framework IOSurface -framework CoreFoundation -lbsm. Run on macOS.
#include "transport.h"

#include <assert.h>
#include <spawn.h>
#include <stdio.h>
#include <stdlib.h>
#include <sys/wait.h>
#include <unistd.h>

extern char **environ;
static const uint64_t frame_id = UINT64_C(0x1111222233334444);
static const uint64_t generation = UINT64_C(0x4444333322221111);

static void send_frame(const char *name) {
    uint32_t sender = nv_connect(name);
    assert(sender);
    int size = 4;
    CFNumberRef four = CFNumberCreate(NULL, kCFNumberIntType, &size);
    const void *keys[] = {kIOSurfaceWidth, kIOSurfaceHeight, kIOSurfaceBytesPerElement};
    const void *values[] = {four, four, four};
    CFDictionaryRef props = CFDictionaryCreate(NULL, keys, values, 3,
        &kCFTypeDictionaryKeyCallBacks, &kCFTypeDictionaryValueCallBacks);
    IOSurfaceRef surface = IOSurfaceCreate(props);
    CFRelease(props);
    CFRelease(four);
    assert(surface);
    assert(IOSurfaceLock(surface, 0, NULL) == 0);
    *(uint32_t *)IOSurfaceGetBaseAddress(surface) = 0xff123456;
    assert(IOSurfaceUnlock(surface, 0, NULL) == 0);
    assert(nv_send(sender, surface, frame_id, generation, 100));
    CFRelease(surface);
    nv_close_sender(sender);
}

int main(int argc, char **argv) {
    if (argc == 2) {
        send_frame(argv[1]);
        return 0;
    }
    char name[100];
    snprintf(name, sizeof(name), "com.ttjl.work.transfer.%d.%08x", getpid(), arc4random());
    uint32_t listener = nv_listen(name);
    assert(listener);
    assert(!nv_listen(name));
    uint64_t frame = 0, epoch = 0;
    assert(!nv_receive(listener, getpid(), &frame, &epoch, 5));

    // A valid surface from an unrelated process must not pass the PID gate.
    send_frame(name);
    pid_t pid;
    char *args[] = {argv[0], name, NULL};
    assert(!posix_spawn(&pid, argv[0], NULL, NULL, args, environ));
    assert(!nv_receive(listener, pid, &frame, &epoch, 100));
    assert(!frame && !epoch);
    IOSurfaceRef surface = nv_receive(listener, pid, &frame, &epoch, 3000);
    int status;
    assert(waitpid(pid, &status, 0) == pid && WIFEXITED(status) && !WEXITSTATUS(status));
    assert(surface && frame == frame_id && epoch == generation);
    assert(IOSurfaceGetWidth(surface) == 4 && IOSurfaceGetHeight(surface) == 4);
    assert(IOSurfaceLock(surface, kIOSurfaceLockReadOnly, NULL) == 0);
    assert(*(uint32_t *)IOSurfaceGetBaseAddress(surface) == 0xff123456);
    assert(IOSurfaceUnlock(surface, kIOSurfaceLockReadOnly, NULL) == 0);
    CFRelease(surface);
    nv_close_listener(listener);
    puts("NativeTransport: timeout, wrong sender rejection and child IOSurface handoff passed");
    return 0;
}
