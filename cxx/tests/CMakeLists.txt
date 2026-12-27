# cmake -B build -DCMAKE_PREFIX_PATH=<the folder of rstats> && cmake --build build
cmake_minimum_required(VERSION 3.21)
project(rstats_tests CXX)

find_package(rstats REQUIRED)
find_package(Threads REQUIRED)

add_executable(rstats_test test.cpp)
target_compile_features(rstats_test PRIVATE cxx_std_20)
target_link_libraries(rstats_test PRIVATE rstats::rstats Threads::Threads)
if(WIN32)
  add_custom_command(TARGET rstats_test POST_BUILD
    COMMAND ${CMAKE_COMMAND} -E copy_if_different $<TARGET_FILE:rstats::rstats> $<TARGET_FILE_DIR:rstats_test>)
endif()
