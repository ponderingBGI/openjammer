/*
 * ojhost_juce.cpp — the `extern "C"` ABI of ojhost_juce.h, over JUCE 8's
 * plugin hosting. All of Openjammer's C++ is in this one file.
 *
 * Compiled only with the crate's `juce` feature (build.rs drives CMake and
 * fetches JUCE). One process-wide JUCE host serves every plugin: its message
 * thread is the thread that first calls in, which in `oj-plughost` is the
 * main thread, and `ojhost_idle` runs what waits for it.
 *
 * Real time: the [audio] calls of the header only fill buffers `ojhost_prepare`
 * sized, set parameters through JUCE (lock-free for a VST3; an AU's under
 * JUCE's per-instance lock, see `ojhost_queue_param`), and take the editor's
 * changes from a ring that has no lock.
 */
#include "ojhost_juce.h"

#include <juce_audio_processors/juce_audio_processors.h>
#include <juce_audio_basics/juce_audio_basics.h>
#include <juce_gui_basics/juce_gui_basics.h>
#include <juce_gui_extra/juce_gui_extra.h>

#include <atomic>
#include <cmath>
#include <cstdlib>
#include <cstring>
#include <memory>
#include <mutex>
#include <string>
#include <vector>

// Per-OS crash-fault boundary for the foreign `processBlock` call (see
// `ojhost_process_guarded`). Windows uses SEH; POSIX a `sigsetjmp` target and
// chained signal handlers.
#if defined(_WIN32)
#include <windows.h>
#else
#include <csetjmp>
#include <csignal>
#endif
#if JUCE_MAC
#include <CoreFoundation/CoreFoundation.h>
#endif
#if JUCE_LINUX || JUCE_BSD
#include <dlfcn.h>
#include <cstdio>
#endif

using namespace juce;

#if !JUCE_MAC
// JUCE's own "run one waiting message" step, which `runDispatchLoopUntil`
// loops over with a sleep between. Calling it directly runs everything that
// waits and returns at once, so the host's main loop never sleeps in JUCE.
namespace juce::detail {
bool dispatchNextMessageOnSystemQueue (bool returnIfNoPendingMessages);
}
#endif

namespace {

thread_local std::string lastError;

const char* setError (const String& why) {
    lastError = why.toStdString();
    return lastError.c_str();
}

char* dupString (const String& s) {
    auto utf8 = s.toStdString();
    auto* out = static_cast<char*> (std::malloc (utf8.size() + 1));
    if (out != nullptr) std::memcpy (out, utf8.c_str(), utf8.size() + 1);
    return out;
}

// The one JUCE host of this process, made on first use and never torn down:
// JUCE's message manager does not come back cleanly once it has gone.
struct Host {
    ScopedJuceInitialiser_GUI gui;
    AudioPluginFormatManager formats;
    // The formats this build hosts (VST3, AU on macOS, VST2 when provisioned),
    // as JUCE_PLUGINHOST_* in CMakeLists.txt turn them on. A later JUCE 8 than
    // 8.0.4 moved this out of the manager (its BREAKING_CHANGES.md).
    Host() { addDefaultFormatsToManager (formats); }
};

// JUCE's message thread, kept when the host is made on it. JUCE's own
// `MessageManager::isThisTheMessageThread` takes a mutex, and a plugin's
// listeners are called on the audio thread too: they compare with this.
std::atomic<Thread::ThreadID> messageThread { nullptr };

bool onMessageThread() {
    const auto known = messageThread.load (std::memory_order_acquire);
    return known != nullptr && known == Thread::getCurrentThreadId();
}

Host& host() {
    static Host* h = [] {
        auto* made = new Host();
        // The thread that first calls in, which the initialiser above made
        // JUCE's message thread.
        messageThread.store (Thread::getCurrentThreadId(), std::memory_order_release);
        return made;
    }();
    return *h;
}

AudioPluginFormat* formatFor (OjPluginFormat fmt) {
    const char* wanted = nullptr;
    switch (fmt) {
        case OJ_FORMAT_VST2: wanted = "VST"; break;
        case OJ_FORMAT_VST3: wanted = "VST3"; break;
        case OJ_FORMAT_AU:   wanted = "AudioUnit"; break;
        case OJ_FORMAT_CLAP: wanted = nullptr; break;
    }
    if (wanted == nullptr) return nullptr;
    for (auto* f : host().formats.getFormats())
        if (f->getName().equalsIgnoreCase (wanted)) return f;
    return nullptr;
}

const char* formatName (OjPluginFormat fmt) {
    switch (fmt) {
        case OJ_FORMAT_VST2: return "VST2";
        case OJ_FORMAT_VST3: return "VST3";
        case OJ_FORMAT_AU:   return "AU";
        case OJ_FORMAT_CLAP: return "CLAP";
    }
    return "this";
}

#if JUCE_MAC
// The Audio Units an AU bundle registers: one JUCE identifier
// (`AudioUnit:type,subtype,maker`) for each entry of its Info.plist's
// AudioComponents. JUCE 8.0.4, given a bundle's path, reads only the first.
StringArray auComponentsIn (const String& path) {
    StringArray ids;
    const auto utf8 = path.toStdString();
    CFURLRef url = CFURLCreateFromFileSystemRepresentation (nullptr, (const UInt8*) utf8.c_str(), (CFIndex) utf8.size(), true);
    if (url == nullptr) return ids;
    CFBundleRef bundle = CFBundleCreate (kCFAllocatorDefault, url);
    CFRelease (url);
    if (bundle == nullptr) return ids;
    const auto text = [] (CFDictionaryRef entry, CFStringRef key) {
        const auto value = CFDictionaryGetValue (entry, key);
        return value != nullptr && CFGetTypeID (value) == CFStringGetTypeID()
            ? String::fromCFString ((CFStringRef) value) : String();
    };
    const auto list = CFBundleGetValueForInfoDictionaryKey (bundle, CFSTR ("AudioComponents"));
    if (list != nullptr && CFGetTypeID (list) == CFArrayGetTypeID()) {
        for (CFIndex i = 0; i < CFArrayGetCount ((CFArrayRef) list); ++i) {
            const auto entry = CFArrayGetValueAtIndex ((CFArrayRef) list, i);
            if (entry == nullptr || CFGetTypeID (entry) != CFDictionaryGetTypeID()) continue;
            const auto type = text ((CFDictionaryRef) entry, CFSTR ("type"));
            const auto subtype = text ((CFDictionaryRef) entry, CFSTR ("subtype"));
            const auto maker = text ((CFDictionaryRef) entry, CFSTR ("manufacturer"));
            if (type.isNotEmpty() && subtype.isNotEmpty() && maker.isNotEmpty())
                ids.add ("AudioUnit:" + type + "," + subtype + "," + maker);
        }
    }
    CFRelease (bundle);
    return ids;
}
#endif

// Every plugin of `format` in the file or bundle `path`, as JUCE describes it.
void typesIn (AudioPluginFormat& fmt, [[maybe_unused]] OjPluginFormat format, const String& path,
              OwnedArray<PluginDescription>& types) {
   #if JUCE_MAC
    // A bundle with several Audio Units: each by its own identifier, which
    // JUCE then finds in the system's registry.
    if (format == OJ_FORMAT_AU) {
        const auto ids = auComponentsIn (path);
        if (ids.size() > 1) {
            for (const auto& id : ids) fmt.findAllTypesForFile (types, id);
            return;
        }
    }
   #endif
    fmt.findAllTypesForFile (types, path);
}

// Of a plugin's inputs and outputs only the first is a port of a node: a
// side-chain hears silence, and what goes to another output is let go. They
// all stay on as the plugin has them, though. Many plugins read or write every
// one they were made with, and fall when a host has turned one off.
int mainChannels (AudioPluginInstance& inst, bool input) {
    return inst.getBusCount (input) > 0 ? inst.getChannelCountOfBus (input, 0) : 0;
}

// A parameter the person cannot reach as a port: one the plugin does not let
// a host automate (JUCE's VST3 plugins list 2,048 such "MIDI CC" ones), and
// the plugin's own bypass, as the node has its own.
bool isHiddenParam (AudioPluginInstance& inst, AudioProcessorParameter& p) {
    return ! p.isAutomatable() || &p == inst.getBypassParameter();
}

uint32_t paramFlags (AudioPluginInstance& inst, AudioProcessorParameter& p) {
    uint32_t flags = 0;
    // CLAP's stepped means whole numbers in the parameter's range, which
    // here is 0..1: only a switch (two states, 0 and 1) is that. A choice
    // of more is left unstepped, or a step of 1 would reach only its ends.
    if (p.isBoolean() || (p.isDiscrete() && p.getNumSteps() == 2)) flags |= OJ_PARAM_STEPPED;
    if (isHiddenParam (inst, p)) flags |= OJ_PARAM_HIDDEN;
    if (&p == inst.getBypassParameter()) flags |= OJ_PARAM_BYPASS | OJ_PARAM_HIDDEN;
    return flags;
}

// The format's stable id of a parameter (a VST3 ParamID, an AU parameter id),
// or its index when the format has none that is a number.
uint32_t paramId (AudioProcessorParameter& p, int index) {
    if (auto* hosted = dynamic_cast<HostedAudioProcessorParameter*> (&p)) {
        const auto id = hosted->getParameterID().trim();
        if (id.isNotEmpty() && id.containsOnly ("0123456789")) {
            const auto value = id.getLargeIntValue();
            if (value >= 0 && value <= (int64) 0xfffffffe) return (uint32_t) value;
        }
    }
    return (uint32_t) index;
}

OjHostedParam* copyParams (AudioPluginInstance& inst) {
    auto& params = inst.getParameters();
    if (params.isEmpty()) return nullptr;
    auto* out = static_cast<OjHostedParam*> (std::calloc ((size_t) params.size(), sizeof (OjHostedParam)));
    if (out == nullptr) return nullptr;
    for (int i = 0; i < params.size(); ++i) {
        auto* p = params[i];
        out[i].id = paramId (*p, i);
        out[i].name = dupString (p->getName (128));
        out[i].unit = dupString (p->getLabel());
        out[i].flags = paramFlags (inst, *p);
        // What the plugin holds when it is loaded, not what it calls its
        // default: a port left unset gives the plugin this value whenever
        // the node starts, and a plugin's declared default is often not the
        // value its own first sound uses (Dexed declares its cutoff 0 and
        // starts open). Unset, a node sounds as the plugin does anywhere.
        out[i].default_value = (double) p->getValue();
    }
    return out;
}

OjPluginFormat formatOf (const PluginDescription& d) {
    if (d.pluginFormatName.equalsIgnoreCase ("VST3")) return OJ_FORMAT_VST3;
    if (d.pluginFormatName.equalsIgnoreCase ("AudioUnit")) return OJ_FORMAT_AU;
    return OJ_FORMAT_VST2;
}

// The format's own identity of a plugin, the same on every computer: for a
// VST3 JUCE's hash of its class id (normalised across platforms), for an AU
// its type, subtype and maker, which JUCE keeps in its identifier.
String identityOf (const PluginDescription& d) {
    if (d.pluginFormatName.equalsIgnoreCase ("AudioUnit"))
        return d.fileOrIdentifier.fromFirstOccurrenceOf ("/", false, false);
    return String::toHexString ((uint32) d.uniqueId).paddedLeft ('0', 8);
}

std::unique_ptr<AudioPluginInstance> instantiate (const PluginDescription& d, String& error) {
    return host().formats.createPluginInstance (d, 48000.0, 512, error);
}

void freeDesc (OjPluginDesc& d) {
    std::free (const_cast<char*> (d.identity));
    std::free (const_cast<char*> (d.name));
    std::free (const_cast<char*> (d.vendor));
    std::free (const_cast<char*> (d.category));
    std::free (const_cast<char*> (d.version));
    if (d.params != nullptr) {
        for (uint32_t p = 0; p < d.param_count; ++p) {
            std::free (const_cast<char*> (d.params[p].name));
            std::free (const_cast<char*> (d.params[p].unit));
        }
        std::free (const_cast<OjHostedParam*> (d.params));
    }
}

// The plugin's own changes to its parameters: what its editor did, on the
// message thread, in order with the gestures around it; and what its
// processor said on the audio thread (a preset it loaded, a program change),
// kept as the latest value of each parameter until taken. Changes the host
// made itself, or that only repeat the value the host knows, are not told: a
// plugin that resets its parameters after a state, or echoes back what it
// was given, has changed nothing.
struct Gestures final : AudioProcessorParameter::Listener {
    explicit Gestures (AudioPluginInstance& inst)
        : count (inst.getParameters().size()),
          known (new std::atomic<float>[(size_t) jmax (1, count)]),
          pending (new std::atomic<float>[(size_t) jmax (1, count)]),
          before (new std::atomic<float>[(size_t) jmax (1, count)]),
          dirty (new std::atomic<bool>[(size_t) jmax (1, count)]),
          told (new bool[(size_t) jmax (1, count)]),
          ring (new Slot[capacity]) {
        auto& params = inst.getParameters();
        for (int i = 0; i < count; ++i) {
            known[(size_t) i].store (params[i]->getValue(), std::memory_order_relaxed);
            dirty[(size_t) i].store (false, std::memory_order_relaxed);
            told[(size_t) i] = ! isHiddenParam (inst, *params[i]);
            params[i]->addListener (this);
        }
    }

    void detach (AudioPluginInstance& inst) {
        auto& params = inst.getParameters();
        for (int i = 0; i < count && i < params.size(); ++i) params[i]->removeListener (this);
    }

    void parameterValueChanged (int index, float value) override {
        if (index < 0 || index >= count) return;
        const auto i = (size_t) index;
        if (muted.load (std::memory_order_relaxed) || ! told[i]) {
            known[i].store (value, std::memory_order_relaxed);
            return;
        }
        const auto was = known[i].exchange (value, std::memory_order_relaxed);
        if (std::abs (was - value) < 1.0e-7f) return;
        if (onMessageThread()) {
            // A value the audio thread left waiting is older than this one,
            // and `take` gives the waiting values last: it is let go, so the
            // last value told is this one.
            dirty[i].store (false, std::memory_order_release);
            push ({ 1, (uint32_t) index, (double) value, (double) was });
        } else {
            // The audio thread: no lock, no memory. The latest value waits,
            // with what was there before the first that waited.
            if (! dirty[i].load (std::memory_order_acquire)) before[i].store (was, std::memory_order_relaxed);
            pending[i].store (value, std::memory_order_relaxed);
            dirty[i].store (true, std::memory_order_release);
            anyDirty.store (true, std::memory_order_release);
        }
    }

    void parameterGestureChanged (int index, bool starting) override {
        if (index < 0 || index >= count || muted.load (std::memory_order_relaxed) || ! told[(size_t) index]) return;
        if (! onMessageThread()) return;
        push ({ starting ? 0u : 2u, (uint32_t) index, 0.0, 0.0 });
    }

    // The editor's changes go from the message thread, the only one that
    // pushes, to the thread that takes them through a ring of `capacity`
    // slots, with no lock on either side. `head` and `tail` only grow. A full
    // ring lets its oldest change go (an engine that does not take them for a
    // long while loses the start of a long gesture, not its end): the pusher
    // moves `tail` on before it writes over that slot, so a taker that read
    // the slot meanwhile fails its own move of `tail` and reads again.
    void push (OjGesture g) {
        const auto h = head.load (std::memory_order_relaxed);
        auto t = tail.load (std::memory_order_acquire);
        if (h - t >= capacity)
            // Fails only when a taker moved `tail` on first: there is room.
            tail.compare_exchange_strong (t, t + 1, std::memory_order_acq_rel, std::memory_order_acquire);
        auto& slot = ring[(size_t) (h % capacity)];
        uint64_t bits = 0, wasBits = 0;
        std::memcpy (&bits, &g.value, sizeof bits);
        std::memcpy (&wasBits, &g.was, sizeof wasBits);
        slot.what.store (((uint64_t) g.kind << 32) | g.index, std::memory_order_relaxed);
        slot.value.store (bits, std::memory_order_relaxed);
        slot.was.store (wasBits, std::memory_order_relaxed);
        head.store (h + 1, std::memory_order_release);
    }

    size_t take (OjGesture* out, size_t cap) {
        size_t n = 0;
        bool left = false;
        for (int attempt = 0; attempt < 4; ++attempt) {
            auto t = tail.load (std::memory_order_acquire);
            const auto h = head.load (std::memory_order_acquire);
            n = (size_t) std::min<uint64_t> (cap, h - t);
            for (size_t k = 0; k < n; ++k) {
                const auto& slot = ring[(size_t) ((t + k) % capacity)];
                const auto what = slot.what.load (std::memory_order_relaxed);
                const auto bits = slot.value.load (std::memory_order_relaxed);
                const auto wasBits = slot.was.load (std::memory_order_relaxed);
                out[k].kind = (uint32_t) (what >> 32);
                out[k].index = (uint32_t) what;
                std::memcpy (&out[k].value, &bits, sizeof bits);
                std::memcpy (&out[k].was, &wasBits, sizeof wasBits);
            }
            if (n == 0 || tail.compare_exchange_strong (t, t + n, std::memory_order_acq_rel, std::memory_order_acquire)) {
                left = false;
                break;
            }
            // The pusher let the oldest go while these were read: read again.
            n = 0;
            left = true;
        }
        // The audio thread's values come after the editor's changes, never
        // before one still waiting in the ring.
        if (left) return 0;
        if (n < cap && anyDirty.exchange (false, std::memory_order_acquire)) {
            for (int i = 0; i < count; ++i) {
                if (! dirty[(size_t) i].load (std::memory_order_acquire)) continue;
                if (n == cap) {
                    anyDirty.store (true, std::memory_order_release);
                    break;
                }
                const auto was = (double) before[(size_t) i].load (std::memory_order_relaxed);
                dirty[(size_t) i].store (false, std::memory_order_release);
                out[n++] = { 1, (uint32_t) i, (double) pending[(size_t) i].load (std::memory_order_relaxed), was };
            }
        }
        return n;
    }

    void heard (int index, float value) {
        if (index >= 0 && index < count) known[(size_t) index].store (value, std::memory_order_relaxed);
    }

    static constexpr size_t capacity = 8192;
    const int count;
    std::unique_ptr<std::atomic<float>[]> known;
    std::unique_ptr<std::atomic<float>[]> pending;
    std::unique_ptr<std::atomic<float>[]> before;
    std::unique_ptr<std::atomic<bool>[]> dirty;
    std::unique_ptr<bool[]> told;
    std::atomic<bool> anyDirty { false };
    struct Slot {
        std::atomic<uint64_t> what { 0 }; // kind << 32 | index
        std::atomic<uint64_t> value { 0 }; // the double's bits
        std::atomic<uint64_t> was { 0 }; // and those of the one before
    };
    static_assert (std::atomic<uint64_t>::is_always_lock_free);
    std::unique_ptr<Slot[]> ring;
    std::atomic<uint64_t> head { 0 };
    std::atomic<uint64_t> tail { 0 };
    std::atomic<bool> muted { false };
};

// What a plugin says of itself beyond its parameters: another program, a
// sample, a setting of its own. JUCE calls this from any thread, the audio
// thread too: one flag, no lock.
struct StateWatch final : AudioProcessorListener {
    void audioProcessorParameterChanged (AudioProcessor*, int, float) override {}
    void audioProcessorChanged (AudioProcessor*, const ChangeDetails& details) override {
        if (details.nonParameterStateChanged || details.programChanged)
            changed.store (true, std::memory_order_release);
    }
    std::atomic<bool> changed { false };
};

struct HostWindow;

} // namespace

// Where the song is, which a plugin asks for while it makes a block.
struct Song final : AudioPlayHead {
    Optional<PositionInfo> at;
    Optional<PositionInfo> getPosition() const override { return at; }
};

struct OjPlugin {
    // Before the instance, which asks it until it is gone.
    Song song;
    std::unique_ptr<AudioPluginInstance> instance;
    std::unique_ptr<Gestures> gestures;
    StateWatch watch;
    std::unique_ptr<HostWindow> editor;
    AudioBuffer<float> buffer;
    MidiBuffer midi;
    // What the plugin made in the block before, and the next of it to be asked for.
    MidiBuffer made;
    MidiBufferIterator next = made.cbegin();
    int maxBlock = 0;
    int preparedChannels = 0;
    double rate = 48000.0;
    bool prepared = false;
};

namespace {

#if JUCE_LINUX || JUCE_BSD
// What a desktop goes by to treat a plugin's window as part of Openjammer,
// which JUCE says nothing of: a dialog floats where windows are tiled, stays
// over the window it is transient for, and is grouped and drawn with the
// icon of its class. Written as properties over a connection of its own,
// with the library JUCE loads too, so that nothing of X11 is linked.
struct Desk {
    using Xid = unsigned long;

    // Tell the desktop about `window`, before it is shown. `placed`: it is
    // to stay where it is put; else the desktop finds it a place.
    static void tell (Xid window, bool placed) {
        static const Desk desk;
        if (desk.display == nullptr) return;
        static const char name[] = "openjammer\0openjammer";
        desk.change (desk.display, window, desk.atom ("WM_CLASS"), desk.atom ("STRING"), 8, replace,
                     reinterpret_cast<const unsigned char*> (name), (int) sizeof (name));
        desk.put (window, "_NET_WM_WINDOW_TYPE", "ATOM", { desk.atom ("_NET_WM_WINDOW_TYPE_DIALOG") });
        if (const auto app = desk.app()) desk.put (window, "WM_TRANSIENT_FOR", "WINDOW", { app });
        // WM_SIZE_HINTS, whose first field says which others count. The
        // place is that of the content, not of the frame around it, or the
        // window would creep by a title bar each time it is opened.
        auto hints = desk.get (window, "WM_NORMAL_HINTS", "WM_SIZE_HINTS");
        hints.resize (18, 0);
        const Xid position = 1 | 4, gravity = 512, staticGravity = 10;
        hints[0] = (hints[0] & ~position) | gravity | (placed ? position : 0);
        hints[17] = staticGravity;
        desk.put (window, "WM_NORMAL_HINTS", "WM_SIZE_HINTS", hints);
        desk.sync (desk.display, 0);
    }

private:
    static constexpr int replace = 0;

    Desk() {
        void* x11 = dlopen ("libX11.so.6", RTLD_LAZY | RTLD_LOCAL);
        if (x11 == nullptr) return;
        const auto find = [&] (auto& function, const char* symbol) {
            function = reinterpret_cast<std::remove_reference_t<decltype (function)>> (dlsym (x11, symbol));
            return function != nullptr;
        };
        void* (*open) (const char*) = nullptr;
        if (find (open, "XOpenDisplay") && find (intern, "XInternAtom") && find (change, "XChangeProperty")
            && find (read, "XGetWindowProperty") && find (root, "XDefaultRootWindow") && find (sync, "XSync")
            && find (release, "XFree"))
            display = open (nullptr);
    }

    Xid atom (const char* name) const { return intern (display, name, 0); }

    void put (Xid window, const char* name, const char* type, const std::vector<Xid>& values) const {
        change (display, window, atom (name), atom (type), 32, replace,
                reinterpret_cast<const unsigned char*> (values.data()), (int) values.size());
    }

    std::vector<Xid> get (Xid window, const char* name, const char* type) const {
        Xid actual = 0, count = 0, after = 0;
        int format = 0;
        unsigned char* data = nullptr;
        std::vector<Xid> values;
        const int failed = read (display, window, atom (name), 0, 4096, 0, atom (type), &actual, &format,
                                 &count, &after, &data);
        if (failed == 0 && data != nullptr && format == 32) {
            const auto* first = reinterpret_cast<const Xid*> (data);
            values.assign (first, first + count);
        }
        if (data != nullptr) release (data);
        return values;
    }

    // Openjammer's own window, when it is one of X11's: the engine names the
    // process that started it.
    Xid app() const {
        const char* named = std::getenv ("OJ_APP_PID");
        const Xid pid = named != nullptr ? std::strtoul (named, nullptr, 10) : 0;
        if (pid <= 1) return 0;
        for (const auto window : get (root (display), "_NET_CLIENT_LIST", "WINDOW")) {
            const auto owner = get (window, "_NET_WM_PID", "CARDINAL");
            if (! owner.empty() && owner[0] == pid) return window;
        }
        return 0;
    }

    void* display = nullptr;
    Xid (*intern) (void*, const char*, int) = nullptr;
    int (*change) (void*, Xid, Xid, Xid, int, int, const unsigned char*, int) = nullptr;
    int (*read) (void*, Xid, Xid, long, long, int, Xid, Xid*, int*, Xid*, Xid*, unsigned char**) = nullptr;
    Xid (*root) (void*) = nullptr;
    int (*sync) (void*, int) = nullptr;
    int (*release) (void*) = nullptr;
};
#endif

// The window of a plugin's editor: a plain native window with the editor in
// it. Closing it hides it and is noted for the host, which then lets it go.
struct HostWindow final : DocumentWindow {
    HostWindow (const String& title, Component* content)
        : DocumentWindow (title, Colours::black, DocumentWindow::closeButton | DocumentWindow::minimiseButton, false) {
        setUsingNativeTitleBar (true);
        setContentOwned (content, true);
    }

    // Make the native window, not shown yet. Once, and whether its size may
    // change is settled then: JUCE makes a window anew for that, shows it as
    // it does, and with it goes what a plugin drew in.
    void make (bool resizable) {
        if (isOnDesktop()) return;
        setResizable (resizable, false);
        addToDesktop();
    }

    void show (const OjPlace* at) {
        if (! isVisible()) {
            const bool placed = at != nullptr && onScreen (*at);
            if (placed && isResizable()) setContentComponentSize (at->width, at->height);
           #if JUCE_LINUX || JUCE_BSD
            // The corner is where a desktop that heeds no hint expects a
            // window that has no place of its own.
            setTopLeftPosition (placed ? juce::Point<int> (at->x, at->y) : juce::Point<int>());
            // Answered by the display, which then knows of the window.
            Desktop::getInstance().getMainMouseSource().getScreenPosition();
            if (auto* peer = getPeer()) Desk::tell ((Desk::Xid) (pointer_sized_uint) peer->getNativeHandle(), placed);
           #else
            if (placed) setTopLeftPosition (at->x, at->y);
            else centreWithSize (getWidth(), getHeight());
           #endif
            setVisible (true);
        }
        if (isMinimised()) setMinimised (false);
        toFront (true);
    }

    // Asked all the time, so it asks the display nothing: a round trip takes
    // the events that wait into Xlib, where JUCE, which watches the
    // connection, does not find them.
    bool place (OjPlace& out) const {
        if (! isVisible()) return false;
        const auto* content = getContentComponent();
        out = { getX(), getY(), content->getWidth(), content->getHeight() };
        return true;
    }

    void closeButtonPressed() override {
        closed = true;
        setVisible (false);
    }

    bool closed = false;

private:
    // Whether the middle of its top edge, where it is taken hold of, is on a
    // screen that is there now.
    static bool onScreen (const OjPlace& at) {
        const juce::Point<int> top (at.x + at.width / 2, at.y);
        for (const auto& display : Desktop::getInstance().getDisplays().displays)
            if (display.totalArea.contains (top)) return true;
        return false;
    }
};

// While the host itself changes the plugin (a state, a start), what the
// plugin tells its listeners is the host's doing, not a person's.
struct Muted {
    explicit Muted (OjPlugin& p) : plugin (p) { if (plugin.gestures) plugin.gestures->muted.store (true); }
    ~Muted() {
        if (plugin.gestures == nullptr || plugin.instance == nullptr) return;
        auto& params = plugin.instance->getParameters();
        for (int i = 0; i < params.size(); ++i) plugin.gestures->heard (i, params[i]->getValue());
        plugin.gestures->muted.store (false);
        plugin.watch.changed.store (false, std::memory_order_release);
    }
    OjPlugin& plugin;
};

} // namespace

extern "C" {

#if !defined(_WIN32)
namespace {
static void ojInstallHandlersOnce();
} // namespace
#endif

OjProbeResult ojhost_probe (const char* path, OjPluginFormat format, const char** err) {
    OjProbeResult result { nullptr, 0 };
    auto* fmt = formatFor (format);
    if (fmt == nullptr) {
        if (err) *err = setError (String ("this host was built without ") + formatName (format));
        return result;
    }
    OwnedArray<PluginDescription> types;
    typesIn (*fmt, format, String::fromUTF8 (path), types);
    if (types.isEmpty()) {
        if (err) *err = setError (String ("no ") + formatName (format) + " plugin in it");
        return result;
    }
    std::vector<OjPluginDesc> found;
    String why;
    for (auto* t : types) {
        String error;
        auto inst = instantiate (*t, error);
        if (inst == nullptr) {
            why = t->name + ": " + (error.isNotEmpty() ? error : String ("it would not load"));
            continue;
        }
        OjPluginDesc d {};
        d.identity = dupString (identityOf (*t));
        d.name = dupString (t->name);
        d.vendor = dupString (t->manufacturerName);
        d.category = dupString (t->category);
        d.version = dupString (t->version);
        d.format = formatOf (*t);
        // One that only makes notes calls itself an instrument too, as a host
        // may take no other on a track of notes: it is none, nothing is heard.
        d.is_instrument = mainChannels (*inst, false) > 0
            && (t->isInstrument || (mainChannels (*inst, true) == 0 && inst->acceptsMidi())) ? 1 : 0;
        d.accepts_midi = inst->acceptsMidi() ? 1 : 0;
        d.makes_midi = inst->producesMidi() ? 1 : 0;
        // Not `hasEditor()`: JUCE's VST3 host answers it by making the
        // editor, which some plugins cannot do without a display (Dexed
        // crashes). Whether there is one is found when it is opened.
        d.has_editor = 1;
        d.main_in = (uint16_t) jlimit (0, 64, mainChannels (*inst, true));
        d.main_out = (uint16_t) jlimit (0, 64, mainChannels (*inst, false));
        d.total_in = (uint16_t) jlimit (0, 64, inst->getTotalNumInputChannels());
        d.total_out = (uint16_t) jlimit (0, 64, inst->getTotalNumOutputChannels());
        d.param_count = (uint32_t) inst->getParameters().size();
        d.params = copyParams (*inst);
        d.latency_samples = (uint32_t) jmax (0, inst->getLatencySamples());
        found.push_back (d);
    }
    if (found.empty()) {
        if (err) *err = setError (why);
        return result;
    }
    result.items = static_cast<OjPluginDesc*> (std::malloc (sizeof (OjPluginDesc) * found.size()));
    if (result.items == nullptr) {
        for (auto& d : found) freeDesc (d);
        if (err) *err = setError ("out of memory");
        return result;
    }
    std::memcpy (result.items, found.data(), sizeof (OjPluginDesc) * found.size());
    result.count = found.size();
    return result;
}

void ojhost_free_probe (OjProbeResult result) {
    for (size_t i = 0; i < result.count; ++i) freeDesc (result.items[i]);
    std::free (result.items);
}

OjPlugin* ojhost_load (const char* path, OjPluginFormat format, const char* identity,
                       const char* name, const char* vendor, const char** err) {
    auto* fmt = formatFor (format);
    if (fmt == nullptr) {
        if (err) *err = setError (String ("this host was built without ") + formatName (format));
        return nullptr;
    }
    OwnedArray<PluginDescription> types;
    typesIn (*fmt, format, String::fromUTF8 (path), types);
    const auto wantedIdentity = String::fromUTF8 (identity);
    const auto wantedName = String::fromUTF8 (name);
    const auto wantedVendor = String::fromUTF8 (vendor);
    PluginDescription* chosen = nullptr;
    // The class itself: two classes of one file can share a maker and a name.
    if (wantedIdentity.isNotEmpty())
        for (auto* t : types)
            if (identityOf (*t) == wantedIdentity) { chosen = t; break; }
    if (chosen == nullptr)
        for (auto* t : types)
            if (t->name == wantedName && t->manufacturerName == wantedVendor) { chosen = t; break; }
    if (chosen == nullptr && types.size() == 1) chosen = types[0];
    if (chosen == nullptr) {
        if (err) *err = setError ("the file holds no plugin " + wantedName + " by " + wantedVendor);
        return nullptr;
    }
    String error;
    auto inst = instantiate (*chosen, error);
    if (inst == nullptr) {
        if (err) *err = setError (error.isNotEmpty() ? error : String ("the plugin would not load"));
        return nullptr;
    }
    auto* p = new (std::nothrow) OjPlugin();
    if (p == nullptr) {
        if (err) *err = setError ("out of memory");
        return nullptr;
    }
    p->instance = std::move (inst);
    p->gestures = std::make_unique<Gestures> (*p->instance);
    p->instance->addListener (&p->watch);
    p->instance->setPlayHead (&p->song);
    return p;
}

int32_t ojhost_prepare (OjPlugin* plugin, double sample_rate, int32_t max_block) {
    if (plugin == nullptr || plugin->instance == nullptr) return 0;
    Muted muted (*plugin);
    if (plugin->prepared) plugin->instance->releaseResources();
    plugin->maxBlock = jmax (1, (int) max_block);
    plugin->rate = sample_rate;
    plugin->preparedChannels = jmax (1, jmax (plugin->instance->getTotalNumInputChannels(),
                                              plugin->instance->getTotalNumOutputChannels()));
    plugin->buffer.setSize (plugin->preparedChannels, plugin->maxBlock, false, true, false);
    // Notes are a few bytes each; this holds far more than a block carries.
    plugin->midi.ensureSize (8192);
    plugin->made.ensureSize (8192);
    plugin->next = plugin->made.cbegin();
    plugin->instance->setRateAndBufferSizeDetails (sample_rate, plugin->maxBlock);
    plugin->instance->prepareToPlay (sample_rate, plugin->maxBlock);
    plugin->prepared = true;
#if !defined(_WIN32)
    // The crash guard's process-wide handlers are installed here, off the
    // audio thread, for `ojhost_process_guarded`.
    ojInstallHandlersOnce();
#endif
    return 1;
}

void ojhost_release (OjPlugin* plugin) {
    if (plugin == nullptr || plugin->instance == nullptr || ! plugin->prepared) return;
    plugin->instance->releaseResources();
    plugin->prepared = false;
}

void ojhost_queue_param (OjPlugin* plugin, uint32_t index, float value) {
    if (plugin == nullptr || plugin->instance == nullptr) return;
    auto& params = plugin->instance->getParameters();
    if (index >= (uint32_t) params.size()) return;
    value = jlimit (0.0f, 1.0f, value);
    // A VST3's value JUCE hands to the processor at the start of the next
    // block, through its lock-free queue, and to its editor later on the
    // message thread. An AU's JUCE sets at once with AudioUnitSetParameter,
    // under the instance's own lock (JUCE 8.0.4 `AUInstanceParameter::
    // setValue`), which JUCE holds only around one such call: an open
    // editor that reads a value then can make this wait for that one read.
    params[(int) index]->setValue (value);
    if (plugin->gestures) plugin->gestures->heard ((int) index, value);
}

void ojhost_queue_midi (OjPlugin* plugin, int32_t frame, uint8_t status, uint8_t data1, uint8_t data2) {
    if (plugin == nullptr) return;
    const uint8_t bytes[3] = { status, data1, data2 };
    const int size = (status & 0xf0) == 0xc0 || (status & 0xf0) == 0xd0 ? 2 : 3;
    plugin->midi.addEvent (bytes, size, jlimit (0, jmax (0, plugin->maxBlock - 1), (int) frame));
}

void ojhost_song (OjPlugin* plugin, const OjSong* song) {
    if (plugin == nullptr) return;
    if (song == nullptr) {
        plugin->song.at = nullopt;
        return;
    }
    AudioPlayHead::PositionInfo at;
    at.setIsPlaying (song->playing != 0);
    at.setBpm (song->bpm);
    at.setPpqPosition (song->beats);
    at.setTimeInSamples (song->frame);
    at.setTimeInSeconds ((double) song->frame / plugin->rate);
    at.setBarCount (song->bar);
    at.setPpqPositionOfLastBarStart (song->bar_start);
    at.setTimeSignature (AudioPlayHead::TimeSignature { song->per_bar, song->unit });
    plugin->song.at = at;
}

size_t ojhost_take_gestures (OjPlugin* plugin, OjGesture* out, size_t cap) {
    if (plugin == nullptr || plugin->gestures == nullptr || out == nullptr) return 0;
    return plugin->gestures->take (out, cap);
}

namespace {
// The buffer back at the size `ojhost_prepare` made, with no memory made:
// JUCE makes new memory to grow a buffer that keeps its content, but not to
// grow one that need not, within what it has. Nothing in it is kept: the
// next block's `fillInputs` writes every frame it lets the plugin see.
void fullSize (OjPlugin* plugin) {
    plugin->buffer.setSize (plugin->preparedChannels, plugin->maxBlock, false, false, true);
}

// Inputs into the plugin's buffer: the channels it has, the rest silent.
int fillInputs (OjPlugin* plugin, const float* const* inputs, int32_t in_channels, int32_t nframes) {
    const int n = jlimit (0, plugin->maxBlock, (int) nframes);
    const int chans = plugin->preparedChannels;
    for (int ch = 0; ch < chans; ++ch) {
        float* dst = plugin->buffer.getWritePointer (ch);
        if (ch < in_channels && inputs[ch] != nullptr)
            std::memcpy (dst, inputs[ch], sizeof (float) * (size_t) n);
        else
            std::memset (dst, 0, sizeof (float) * (size_t) n);
    }
    // Within the capacity `ojhost_prepare` made: no memory is made.
    plugin->buffer.setSize (chans, n, true, false, true);
    return n;
}

void copyOutputs (OjPlugin* plugin, float* const* outputs, int32_t out_channels, int n) {
    const int chans = plugin->preparedChannels;
    const int outs = plugin->instance->getTotalNumOutputChannels();
    for (int ch = 0; ch < out_channels; ++ch) {
        if (outputs[ch] == nullptr) continue;
        if (ch < chans && ch < outs)
            std::memcpy (outputs[ch], plugin->buffer.getReadPointer (ch), sizeof (float) * (size_t) n);
        else
            std::memset (outputs[ch], 0, sizeof (float) * (size_t) n);
    }
    fullSize (plugin);
}

// After a block its MIDI is what the plugin made, where it makes any: kept
// until the next one. The two buffers change places, so no memory is made.
void keepMidi (OjPlugin* plugin) {
    if (plugin->instance->producesMidi()) plugin->made.swapWith (plugin->midi);
    else plugin->made.clear();
    plugin->midi.clear();
    plugin->next = plugin->made.cbegin();
}
} // namespace

int32_t ojhost_next_midi (OjPlugin* plugin, int32_t* frame, uint8_t message[3]) {
    if (plugin == nullptr) return 0;
    while (plugin->next != plugin->made.cend()) {
        const auto event = *plugin->next;
        ++plugin->next;
        if (event.numBytes < 1 || event.numBytes > 3) continue;
        *frame = event.samplePosition;
        for (int i = 0; i < 3; ++i) message[i] = i < event.numBytes ? event.data[i] : (uint8_t) 0;
        return 1;
    }
    return 0;
}

void ojhost_process (OjPlugin* plugin, const float* const* inputs, int32_t in_channels,
                     float* const* outputs, int32_t out_channels, int32_t nframes) {
    if (plugin == nullptr || plugin->instance == nullptr || ! plugin->prepared) return;
    const int n = fillInputs (plugin, inputs, in_channels, nframes);
    plugin->instance->processBlock (plugin->buffer, plugin->midi);
    keepMidi (plugin);
    copyOutputs (plugin, outputs, out_channels, n);
}

// ---------------------------------------------------------------------------
// Crash-fault boundary (Phase A: in-process guard + latch).
//
// The single foreign call — `instance->processBlock(...)` — is wrapped so a
// plugin segfault becomes a RETURN VALUE, not a process crash. We LATCH-and-
// QUARANTINE: on a fault the output is silenced and the Rust `PluginHostNode`
// flips to a dry passthrough and never calls us again this session. We do NOT
// resume the plugin — a fault mid-`malloc` may leave the CRT/arena heap lock
// held, so re-entering (or allocating from a faulted thread) could deadlock; the
// audio thread allocates nothing after the latch, and a clean instance comes back
// only via a fresh off-RT `instantiate`. Full malice/stack-overflow containment
// is a process of its own, which is what the core's `oj-plughost` is: it runs
// plugins unguarded and lets a crash end it. POSIX limits (macOS Mach
// exceptions; a held global lock) are documented here, not silently ignored.
// ---------------------------------------------------------------------------
namespace {

#if defined(OJHOST_FAULT_INJECT)
// DEV/TEST ONLY: a process-global one-shot arm shared by every hosted instance in
// this process. When > 0, the NEXT guarded processBlock (whichever hosted node is
// scheduled first) performs a deliberate null write so the SEH/signal boundary
// below can be PROVEN to catch a real access violation on a live machine — that
// node faults, the Rust latch flips it to a dry passthrough + crash badge, and
// every sibling node keeps playing. Decremented atomically so exactly one block
// faults per arm. Compiled ONLY with `--features juce,fault-inject`; absent from
// any shipped build. Read inside the guard so the fault is caught, not fatal.
std::atomic<int> ojFaultArm{0};
void ojMaybeInjectFault() {
    int armed = ojFaultArm.load(std::memory_order_relaxed);
    while (armed > 0) {
        if (ojFaultArm.compare_exchange_weak(armed, armed - 1,
                                             std::memory_order_relaxed)) {
            // A VOLATILE pointer (not pointer-to-volatile): each read re-loads, so
            // the optimizer can't prove it's null and -Wnull-dereference (under
            // JUCE's -Werror) won't reject this deliberate access violation.
            int* volatile boom = nullptr;
            *boom = 0xC0FFEE; // deliberate fault, INSIDE the guard
            return;
        }
    }
}
#endif

#if defined(_WIN32)

// MSVC SEH must live in a LEAF function with no C++ objects requiring unwinding.
// This one only derefs a pointer and calls a method (the AudioBuffer / MidiBuffer
// are POD members built in ojhost_prepare), so it qualifies — no `/EHa` needed.
static int ojGuardedProcessBlock(OjPlugin* plugin) {
    __try {
#if defined(OJHOST_FAULT_INJECT)
        ojMaybeInjectFault(); // dev/test: prove __except catches a real fault
#endif
        plugin->instance->processBlock(plugin->buffer, plugin->midi);
        return 0;
    } __except (EXCEPTION_EXECUTE_HANDLER) {
        return 1;
    }
}

#else

// POSIX: a thread-local longjmp target + process-global SIGSEGV/SIGILL/SIGFPE/
// SIGBUS handlers that jump back ONLY when a fault happens inside our guard;
// otherwise they chain to the previously-installed handler so a real crash
// elsewhere is never swallowed.
static thread_local sigjmp_buf ojFaultJmp;
static thread_local volatile sig_atomic_t ojInGuard = 0;
static struct sigaction ojPrev[4]; // [SEGV, ILL, FPE, BUS]

static int ojSigIndex(int sig) {
    switch (sig) {
        case SIGSEGV: return 0;
        case SIGILL:  return 1;
        case SIGFPE:  return 2;
        case SIGBUS:  return 3;
        default:      return -1;
    }
}

static void ojFaultHandler(int sig, siginfo_t* info, void* uc) {
    if (ojInGuard) {
        ojInGuard = 0;
        siglongjmp(ojFaultJmp, 1); // back into ojGuardedProcessBlock
    }
    // Not in our guard -> a genuine fault elsewhere: chain to the prior handler.
    const int idx = ojSigIndex(sig);
    if (idx < 0) { signal(sig, SIG_DFL); raise(sig); return; }
    const struct sigaction& prev = ojPrev[idx];
    if ((prev.sa_flags & SA_SIGINFO) != 0) {
        if (prev.sa_sigaction != nullptr) prev.sa_sigaction(sig, info, uc);
    } else if (prev.sa_handler == SIG_IGN) {
        // ignored upstream — leave it
    } else if (prev.sa_handler == SIG_DFL) {
        signal(sig, SIG_DFL);
        raise(sig);
    } else {
        prev.sa_handler(sig);
    }
}

static void ojInstallHandlersOnce() {
    static std::once_flag once;
    std::call_once(once, []() {
        struct sigaction sa;
        std::memset(&sa, 0, sizeof(sa));
        sa.sa_sigaction = ojFaultHandler;
        // SA_ONSTACK: run on the alt stack (survive a stack-overflow SIGSEGV).
        // SA_NODEFER: allow re-entry so the handler can siglongjmp cleanly.
        sa.sa_flags = SA_SIGINFO | SA_ONSTACK | SA_NODEFER;
        sigemptyset(&sa.sa_mask);
        sigaction(SIGSEGV, &sa, &ojPrev[0]);
        sigaction(SIGILL,  &sa, &ojPrev[1]);
        sigaction(SIGFPE,  &sa, &ojPrev[2]);
        sigaction(SIGBUS,  &sa, &ojPrev[3]);
    });
}

// A per-thread alternate signal stack so a stack-overflow fault on the audio
// thread (which cpal, not us, created) can still be caught. The stack is
// thread_local and cpal owns the audio thread, so this can ONLY be armed from
// that thread — a single sigaltstack syscall on its first guarded block, the one
// accepted one-time RT cost (it matters only if a hosted plugin faults via stack
// overflow). The process-global handlers move off-RT to ojhost_prepare.
static void ojInstallAltStackOnce() {
    static thread_local bool installed = false;
    static thread_local char altStack[64 * 1024];
    if (installed) return;
    stack_t ss;
    std::memset(&ss, 0, sizeof(ss));
    ss.ss_sp = altStack;
    ss.ss_size = sizeof(altStack);
    ss.ss_flags = 0;
    sigaltstack(&ss, nullptr);
    installed = true;
}

static int ojGuardedProcessBlock(OjPlugin* plugin) {
    // Process-global handlers are installed off-RT in ojhost_prepare; only the
    // thread_local alt stack must be armed from this (cpal-owned) audio thread.
    ojInstallAltStackOnce();
    if (sigsetjmp(ojFaultJmp, 1) == 0) {
        ojInGuard = 1;
#if defined(OJHOST_FAULT_INJECT)
        ojMaybeInjectFault(); // dev/test: prove the signal guard catches a real fault
#endif
        plugin->instance->processBlock(plugin->buffer, plugin->midi);
        ojInGuard = 0;
        return 0;
    }
    ojInGuard = 0;
    return 1; // returned via siglongjmp: a fault was caught
}

#endif

} // namespace

int32_t ojhost_process_guarded (OjPlugin* plugin, const float* const* inputs, int32_t in_channels,
                                float* const* outputs, int32_t out_channels, int32_t nframes) {
    if (plugin == nullptr || plugin->instance == nullptr || ! plugin->prepared) return OJ_PROCESS_OK;
    const int n = fillInputs (plugin, inputs, in_channels, nframes);
    // The only call that can crash in a third-party plugin, behind the boundary.
    if (ojGuardedProcessBlock (plugin) != 0) {
        for (int ch = 0; ch < out_channels; ++ch)
            if (outputs[ch] != nullptr) std::memset (outputs[ch], 0, sizeof (float) * (size_t) n);
        fullSize (plugin);
        return OJ_PROCESS_FAULT;
    }
    plugin->midi.clear();
    copyOutputs (plugin, outputs, out_channels, n);
    return OJ_PROCESS_OK;
}

#if defined(OJHOST_FAULT_INJECT)
void ojhost_arm_fault (void) {
    ojFaultArm.fetch_add (1, std::memory_order_relaxed);
}
#endif

uint32_t ojhost_latency_samples (const OjPlugin* plugin) {
    if (plugin == nullptr || plugin->instance == nullptr) return 0;
    return (uint32_t) jmax (0, plugin->instance->getLatencySamples());
}

uint32_t ojhost_tail_samples (const OjPlugin* plugin) {
    if (plugin == nullptr || plugin->instance == nullptr) return 0;
    const double seconds = plugin->instance->getTailLengthSeconds();
    if (! std::isfinite (seconds)) return UINT32_MAX;
    const double samples = std::ceil (jmax (0.0, seconds) * plugin->rate);
    return samples >= (double) UINT32_MAX ? UINT32_MAX : (uint32_t) samples;
}

uint32_t ojhost_param_count (const OjPlugin* plugin) {
    if (plugin == nullptr || plugin->instance == nullptr) return 0;
    return (uint32_t) plugin->instance->getParameters().size();
}

int32_t ojhost_param_text (OjPlugin* plugin, uint32_t index, float value, char* buf, size_t cap) {
    if (plugin == nullptr || plugin->instance == nullptr || buf == nullptr || cap == 0) return 0;
    auto& params = plugin->instance->getParameters();
    if (index >= (uint32_t) params.size()) return 0;
    const auto text = params[(int) index]->getText (jlimit (0.0f, 1.0f, value), 128).toStdString();
    if (text.empty()) return 0;
    const size_t n = std::min<size_t> (cap - 1, text.size());
    std::memcpy (buf, text.data(), n);
    buf[n] = 0;
    return 1;
}

uint8_t* ojhost_get_state (OjPlugin* plugin, size_t* out_len) {
    if (out_len != nullptr) *out_len = 0;
    if (plugin == nullptr || plugin->instance == nullptr) return nullptr;
    MemoryBlock block;
    plugin->instance->getStateInformation (block);
    const auto n = (size_t) block.getSize();
    if (n == 0) return nullptr;
    auto* out = static_cast<uint8_t*> (std::malloc (n));
    if (out == nullptr) return nullptr;
    std::memcpy (out, block.getData(), n);
    if (out_len != nullptr) *out_len = n;
    return out;
}

void ojhost_free_state (uint8_t* data, size_t /*len*/) {
    std::free (data);
}

int32_t ojhost_take_state_changed (OjPlugin* plugin) {
    return plugin != nullptr && plugin->watch.changed.exchange (false, std::memory_order_acquire) ? 1 : 0;
}

void ojhost_set_state (OjPlugin* plugin, const uint8_t* data, size_t len) {
    if (plugin == nullptr || plugin->instance == nullptr || data == nullptr || len == 0) return;
    Muted muted (*plugin);
    plugin->instance->setStateInformation (data, (int) len);
}

#if JUCE_LINUX || JUCE_BSD
// JUCE sets X error handlers only in a JUCEApplication, which this host is
// not; Xlib's own handler ends the process on any error. A window manager
// that lacks an atom JUCE asks for (or none at all) gives BadAtom on the
// first window, so the host keeps its own handler: say it, go on.
static int ojXError (void*, void* event) {
    struct XErrorHead { int type; void* display; unsigned long resource, serial; unsigned char code, request, minor; };
    const auto* e = static_cast<const XErrorHead*> (event);
    std::fprintf (stderr, "oj-plughost: X error %u on request %u, ignored\n", (unsigned) e->code, (unsigned) e->request);
    return 0;
}

static void ojKeepXErrors() {
    static std::once_flag once;
    std::call_once (once, [] {
        void* x11 = dlopen ("libX11.so.6", RTLD_LAZY | RTLD_GLOBAL);
        if (x11 == nullptr) return;
        using Handler = int (*) (void*, void*);
        using SetHandler = Handler (*) (Handler);
        if (auto set = reinterpret_cast<SetHandler> (dlsym (x11, "XSetErrorHandler")))
            set (ojXError);
    });
}
#endif

} // extern "C"

namespace {

// Whether a window can be shown; `err` says why when not.
bool canShow (const char** err) {
   #if JUCE_LINUX || JUCE_BSD
    // JUCE draws windows with X11 only.
    if (std::getenv ("DISPLAY") == nullptr || *std::getenv ("DISPLAY") == 0) {
        if (err) *err = setError ("there is no display to show the editor on (DISPLAY is not set)");
        return false;
    }
    ojKeepXErrors();
   #endif
    host();
    if (Desktop::getInstance().getDisplays().getPrimaryDisplay() == nullptr) {
        if (err) *err = setError ("there is no display to show the editor on");
        return false;
    }
    return true;
}

} // namespace

struct OjWindow {
   #if JUCE_LINUX || JUCE_BSD
    using Content = XEmbedComponent;
    static Content* made() { return new XEmbedComponent (XEmbedComponentOptions{}.withIgnoreXembedMapped()); }
    void* parent() { return (void*) (pointer_sized_uint) content->getHostWindowID(); }
   #else
    using Content = Component;
    static Content* made() { return new Component(); }
    void* parent() { return window.getPeer()->getNativeHandle(); }
   #endif

    explicit OjWindow (const String& title) : content (made()), window (title, content) {}

    double scale() {
       #if JUCE_MAC
        return 1.0;
       #else
        if (auto* peer = window.getPeer()) return peer->getPlatformScaleFactor();
        return Desktop::getInstance().getDisplays().getPrimaryDisplay()->scale;
       #endif
    }

    Content* content; // the window's
    HostWindow window;
};

extern "C" {

int32_t ojhost_editor_open (OjPlugin* plugin, const char* title, const OjPlace* at, const char** err) {
    if (plugin == nullptr || plugin->instance == nullptr) {
        if (err) *err = setError ("the plugin is closed");
        return 0;
    }
    if (plugin->editor != nullptr) {
        plugin->editor->closed = false;
        plugin->editor->show (at);
        return 1;
    }
    if (! canShow (err)) return 0;
    if (! plugin->instance->hasEditor()) {
        if (err) *err = setError ("this plugin has no editor of its own");
        return 0;
    }
    auto* editor = plugin->instance->createEditorIfNeeded();
    if (editor == nullptr) {
        if (err) *err = setError ("the plugin would not make its editor");
        return 0;
    }
    if (editor->getWidth() <= 0 || editor->getHeight() <= 0) editor->setSize (640, 480);
    plugin->editor = std::make_unique<HostWindow> (String::fromUTF8 (title), editor);
    plugin->editor->make (editor->isResizable());
    plugin->editor->show (at);
    return 1;
}

int32_t ojhost_editor_place (OjPlugin* plugin, OjPlace* out) {
    return plugin != nullptr && plugin->editor != nullptr && plugin->editor->place (*out) ? 1 : 0;
}

void ojhost_editor_close (OjPlugin* plugin) {
    // The window owns the editor, which goes before its plugin.
    if (plugin != nullptr) plugin->editor.reset();
}

int32_t ojhost_editor_was_closed (OjPlugin* plugin) {
    if (plugin == nullptr || plugin->editor == nullptr || ! plugin->editor->closed) return 0;
    plugin->editor.reset();
    return 1;
}

OjWindow* ojhost_window_make (const char* title, const char** err) {
    return canShow (err) ? new OjWindow (String::fromUTF8 (title)) : nullptr;
}

void* ojhost_window_parent (OjWindow* window) { return window->parent(); }

double ojhost_window_scale (OjWindow* window) { return window->scale(); }

void ojhost_window_fit (OjWindow* window, uint32_t width, uint32_t height, int32_t resizable) {
    window->window.make (resizable != 0);
    const auto scale = window->scale();
    window->window.setContentComponentSize (roundToInt (width / scale), roundToInt (height / scale));
}

void ojhost_window_show (OjWindow* window, const OjPlace* at) { window->window.show (at); }

void ojhost_window_size (OjWindow* window, uint32_t* width, uint32_t* height) {
    const auto scale = window->scale();
    *width = (uint32_t) jmax (1, roundToInt (window->content->getWidth() * scale));
    *height = (uint32_t) jmax (1, roundToInt (window->content->getHeight() * scale));
}

int32_t ojhost_window_place (OjWindow* window, OjPlace* out) { return window->window.place (*out) ? 1 : 0; }

int32_t ojhost_window_closed (OjWindow* window) { return window->window.closed ? 1 : 0; }

void ojhost_window_free (OjWindow* window) { delete window; }

int32_t ojhost_idle (void) {
    if (MessageManager::getInstanceWithoutCreating() == nullptr) return 0;
   #if JUCE_MAC
    // JUCE 8.0.4's macOS loop checks its deadline before it runs the run
    // loop or reads an event, so 0 ms runs nothing. One millisecond runs
    // the run loop once and reads one waiting event (each for at most a
    // millisecond), and the host's main loop goes on a few ms later.
    MessageManager::getInstance()->runDispatchLoopUntil (1);
   #else
    // What waits now, and no more: a plugin that keeps posting does not hold
    // the host's main loop.
    for (int i = 0; i < 256 && detail::dispatchNextMessageOnSystemQueue (true); ++i) {}
   #endif
    return 1;
}

void ojhost_unload (OjPlugin* plugin) {
    if (plugin == nullptr) return;
    plugin->editor.reset();
    if (plugin->instance != nullptr) {
        plugin->instance->removeListener (&plugin->watch);
        if (plugin->gestures) plugin->gestures->detach (*plugin->instance);
        if (plugin->prepared) plugin->instance->releaseResources();
    }
    plugin->instance.reset();
    plugin->gestures.reset();
    delete plugin;
}

} // extern "C"
