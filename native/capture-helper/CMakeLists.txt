cmake_minimum_required(VERSION 3.20)
project(capture_helper LANGUAGES CXX)

set(CMAKE_CXX_STANDARD 17)
set(CMAKE_CXX_STANDARD_REQUIRED ON)
# Link the C++ runtime statically so the app needs no redistributable.
set(CMAKE_MSVC_RUNTIME_LIBRARY "MultiThreaded$<$<CONFIG:Debug>:Debug>")

add_executable(capture-helper main.cpp call_audio.cpp audio_sessions.cpp)
target_compile_definitions(capture-helper PRIVATE UNICODE _UNICODE NOMINMAX WIN32_LEAN_AND_MEAN)
target_link_libraries(capture-helper PRIVATE ole32 mmdevapi dwmapi user32)
if(MSVC)
  target_compile_options(capture-helper PRIVATE /W4 /utf-8)
endif()

# One fixed output folder, whatever the generator or configuration.
set_target_properties(capture-helper PROPERTIES
  RUNTIME_OUTPUT_DIRECTORY "$<1:${CMAKE_CURRENT_SOURCE_DIR}/bin>")

# Plays test sounds for scripts/smoke-test-capture-helper.mjs. Never shipped.
add_executable(tone test/tone.cpp)
target_compile_definitions(tone PRIVATE UNICODE _UNICODE NOMINMAX)
target_link_libraries(tone PRIVATE ole32 mmdevapi)
set_target_properties(tone PROPERTIES
  RUNTIME_OUTPUT_DIRECTORY "$<1:${CMAKE_CURRENT_SOURCE_DIR}/build/test>")

# Tries audio routing on a real PC and prints what worked. Never shipped.
add_executable(routing-test test/routing_test.cpp routing_engine.cpp app_output.cpp audio_sessions.cpp)
target_compile_definitions(routing-test PRIVATE UNICODE _UNICODE NOMINMAX WIN32_LEAN_AND_MEAN)
target_include_directories(routing-test PRIVATE ${CMAKE_CURRENT_SOURCE_DIR})
target_link_libraries(routing-test PRIVATE ole32 mmdevapi avrt runtimeobject)
if(MSVC)
  target_compile_options(routing-test PRIVATE /W4 /utf-8)
endif()
set_target_properties(routing-test PROPERTIES
  RUNTIME_OUTPUT_DIRECTORY "$<1:${CMAKE_CURRENT_SOURCE_DIR}/build/test>")
