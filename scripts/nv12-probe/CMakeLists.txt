cmake_minimum_required(VERSION 3.20)
project(nv12_probe LANGUAGES CXX)
add_executable(nv12-probe probe.cc)
target_compile_features(nv12-probe PRIVATE cxx_std_17)
target_link_libraries(nv12-probe PRIVATE d3d11 dxgi)

enable_testing()
add_test(NAME nv12-copy COMMAND nv12-probe)
add_test(NAME nv12-wrong-slice COMMAND ${CMAKE_COMMAND} -DPROBE=$<TARGET_FILE:nv12-probe> -P ${CMAKE_CURRENT_SOURCE_DIR}/negative.cmake)
