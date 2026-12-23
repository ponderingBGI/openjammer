# CMakeLists.txt — builds the bundled JUCE 8 plugin-host shim as a static
# library that the Rust crate links. Driven by `build.rs` (the `cmake` crate)
# ONLY when oj-hosting is built with `--features juce`.
#
# JUCE 8 is pulled via FetchContent so no system install is required. JUCE is
# used here under AGPL-3.0 (OpenJammer is AGPL-3.0). The VST3 SDK JUCE bundles
# is MIT licensed from JUCE 8.0.11 on (it was Steinberg's proprietary licence
# or GPLv3 before), which is why the pin below must stay at 8.0.12 or later.
# VST2 is discontinued and must be owner-provisioned via OJHOST_VST2_SDK_DIR;
# this file never fetches or vendors VST2 headers.
cmake_minimum_required(VERSION 3.22)
# clap-juce-extensions includes C translation units. Declare C up front so
# cross-target macOS generation has CMAKE_C_COMPILE_OBJECT available.
project(ojhost_juce LANGUAGES C CXX)

set(CMAKE_CXX_STANDARD 17)
set(CMAKE_CXX_STANDARD_REQUIRED ON)
set(CMAKE_POSITION_INDEPENDENT_CODE ON)

include(FetchContent)

# --- JUCE 8 ----------------------------------------------------------------
# The pinned release: its tag, and the commit the tag points at. The fetch
# takes the tag (a shallow clone); the commit is checked after it, so a tag
# moved upstream fails the build instead of building something else.
set(OJHOST_JUCE_TAG "8.0.17-security")
set(OJHOST_JUCE_COMMIT "dabd5ad13cd869cba41046947fffc8e5ce5cd662")
# The oldest JUCE this host accepts, from a checkout given in place of the pin
# (FETCHCONTENT_SOURCE_DIR_JUCE, which build.rs sets from OJHOST_JUCE_SOURCE_DIR).
# 8.0.12 is the owner's floor for shipping: its bundled VST3 SDK is MIT.
set(OJHOST_JUCE_MIN_VERSION "8.0.12")

FetchContent_Declare(
    JUCE
    GIT_REPOSITORY https://github.com/juce-framework/JUCE.git
    GIT_TAG ${OJHOST_JUCE_TAG}
    GIT_SHALLOW ON)
FetchContent_MakeAvailable(JUCE)

# Check the JUCE found before any of it is compiled (this runs at configure
# time): its version from its own header, and, when it is the pinned fetch,
# the commit.
set(_oj_juce_header "${juce_SOURCE_DIR}/modules/juce_core/system/juce_StandardHeader.h")
if(NOT EXISTS "${_oj_juce_header}")
    message(FATAL_ERROR "oj-hosting: no JUCE at ${juce_SOURCE_DIR} (missing ${_oj_juce_header})")
endif()
file(STRINGS "${_oj_juce_header}" _oj_juce_defs
     REGEX "^#define[ \t]+JUCE_(MAJOR_VERSION|MINOR_VERSION|BUILDNUMBER)[ \t]+[0-9]+")
foreach(_oj_part MAJOR_VERSION MINOR_VERSION BUILDNUMBER)
    set(_oj_juce_${_oj_part} "")
    foreach(_oj_line IN LISTS _oj_juce_defs)
        if(_oj_line MATCHES "JUCE_${_oj_part}[ \t]+([0-9]+)")
            set(_oj_juce_${_oj_part} "${CMAKE_MATCH_1}")
        endif()
    endforeach()
    if(_oj_juce_${_oj_part} STREQUAL "")
        message(FATAL_ERROR "oj-hosting: cannot read JUCE_${_oj_part} from ${_oj_juce_header}")
    endif()
endforeach()
set(OJHOST_JUCE_FOUND_VERSION
    "${_oj_juce_MAJOR_VERSION}.${_oj_juce_MINOR_VERSION}.${_oj_juce_BUILDNUMBER}")
if(OJHOST_JUCE_FOUND_VERSION VERSION_LESS OJHOST_JUCE_MIN_VERSION)
    message(FATAL_ERROR
        "oj-hosting: JUCE ${OJHOST_JUCE_FOUND_VERSION} found at ${juce_SOURCE_DIR}, but this host "
        "needs JUCE ${OJHOST_JUCE_MIN_VERSION} or later, the floor set for shipping (JUCE before "
        "8.0.11 bundles a VST3 SDK under Steinberg's proprietary licence or GPLv3, not MIT). "
        "Use the pinned JUCE ${OJHOST_JUCE_TAG} "
        "(unset OJHOST_JUCE_SOURCE_DIR / FETCHCONTENT_SOURCE_DIR_JUCE) or a newer checkout.")
endif()
if(NOT FETCHCONTENT_SOURCE_DIR_JUCE)
    find_package(Git QUIET)
    if(GIT_FOUND)
        execute_process(
            COMMAND "${GIT_EXECUTABLE}" rev-parse HEAD
            WORKING_DIRECTORY "${juce_SOURCE_DIR}"
            OUTPUT_VARIABLE _oj_juce_head
            OUTPUT_STRIP_TRAILING_WHITESPACE
            RESULT_VARIABLE _oj_juce_rev)
        if(NOT _oj_juce_rev EQUAL 0 OR NOT _oj_juce_head STREQUAL OJHOST_JUCE_COMMIT)
            message(FATAL_ERROR
                "oj-hosting: the fetched JUCE ${OJHOST_JUCE_TAG} is at commit '${_oj_juce_head}', "
                "not the pinned ${OJHOST_JUCE_COMMIT}. Delete the build tree and try again; if "
                "it persists the tag moved upstream and the pin needs a look.")
        endif()
    endif()
endif()
message(STATUS "oj-hosting: JUCE ${OJHOST_JUCE_FOUND_VERSION} from ${juce_SOURCE_DIR}")
# Name the JUCE tree that is compiled, for the licence notices the installers
# carry: build.rs copies this file into cargo's OUT_DIR, and
# scripts/build-core-bundle.ts copies JUCE's licence texts from that tree.
file(WRITE "${CMAKE_BINARY_DIR}/ojhost-juce-source.txt"
     "source=${juce_SOURCE_DIR}\nversion=${OJHOST_JUCE_FOUND_VERSION}\n")

# --- owner-provisioned SDK paths -------------------------------------------
option(OJHOST_WITH_VST2 "Build VST2 hosting; requires owner-provisioned VST2 SDK headers" OFF)
set(OJHOST_VST2_SDK_DIR "" CACHE PATH "Path to a legally obtained VST2 SDK/header checkout")
set(OJHOST_VST3_SDK_DIR "" CACHE PATH "Optional local Steinberg VST3 SDK checkout")

if(OJHOST_WITH_VST2 AND NOT OJHOST_VST2_SDK_DIR)
    message(FATAL_ERROR "OJHOST_WITH_VST2=ON requires OJHOST_VST2_SDK_DIR")
endif()

# --- the host shim static library ------------------------------------------
add_library(ojhost_juce STATIC ojhost_juce.cpp)
target_include_directories(ojhost_juce PUBLIC ${CMAKE_CURRENT_SOURCE_DIR})

# JUCE module targets we need for hosting third-party plugins.
target_link_libraries(ojhost_juce
    PRIVATE
        juce::juce_audio_processors
        juce::juce_audio_plugin_client
        juce::juce_audio_utils
        juce::juce_audio_devices
        juce::juce_audio_formats
        juce::juce_audio_basics
        juce::juce_gui_extra
        juce::juce_gui_basics
        juce::juce_events
        juce::juce_core
    PUBLIC
        juce::juce_recommended_config_flags
        juce::juce_recommended_warning_flags)

# JUCE hosting feature flags. VST3 + (macOS) AU are built in. CLAP hosting is
# provided by the separate pure-Rust clack backend; clap-juce-extensions is a
# plugin wrapper and explicitly does not implement JUCE host support.
target_compile_definitions(ojhost_juce
    PRIVATE
        JUCE_PLUGINHOST_VST3=1
        $<$<PLATFORM_ID:Darwin>:JUCE_PLUGINHOST_AU=1>
        JUCE_MODAL_LOOPS_PERMITTED=1
        JUCE_WEB_BROWSER=0
        JUCE_USE_CURL=0
        JUCE_MODULE_AVAILABLE_juce_audio_processors=1)

if(OJHOST_VST3_SDK_DIR)
    # A local SDK goes on the include path ahead of the one JUCE bundles, and
    # brings its own licence: Steinberg's SDKs before 3.8 are proprietary or
    # GPLv3, not MIT. Installers never set it; they ship the bundled MIT SDK.
    message(WARNING "oj-hosting: building against the VST3 SDK at ${OJHOST_VST3_SDK_DIR} "
                    "instead of the MIT one JUCE bundles; its licence is not checked here.")
    target_include_directories(ojhost_juce BEFORE PRIVATE ${OJHOST_VST3_SDK_DIR})
endif()

if(OJHOST_WITH_VST2)
    target_compile_definitions(ojhost_juce PRIVATE JUCE_PLUGINHOST_VST=1)
    # VST2 SDK layouts vary. Include the root and the common Steinberg subdirs so
    # JUCE can find aeffect.h / aeffectx.h without copying headers into the repo.
    target_include_directories(ojhost_juce PRIVATE
        ${OJHOST_VST2_SDK_DIR}
        ${OJHOST_VST2_SDK_DIR}/pluginterfaces/vst2.x
        ${OJHOST_VST2_SDK_DIR}/public.sdk/source/vst2.x
        ${OJHOST_VST2_SDK_DIR}/VST2_SDK
        ${OJHOST_VST2_SDK_DIR}/VST2_SDK/pluginterfaces/vst2.x)
endif()

# --- dev/test fault injection ----------------------------------------------
# When ON (Rust `--features juce,fault-inject`), compile a deliberate one-shot
# fault into the guarded processBlock + the `ojhost_arm_fault` entry, so the crash
# boundary (SEH/signal) can be PROVEN on a live machine. OFF for every normal /
# shipped build — the fault code is then absent entirely.
option(OJHOST_FAULT_INJECT "Dev/test: compile the in-guard fault injector" OFF)
if(OJHOST_FAULT_INJECT)
    target_compile_definitions(ojhost_juce PRIVATE OJHOST_FAULT_INJECT=1)
endif()

# Install so the `cmake` Rust crate can find the archive in the build output dir.
install(TARGETS ojhost_juce ARCHIVE DESTINATION lib)
