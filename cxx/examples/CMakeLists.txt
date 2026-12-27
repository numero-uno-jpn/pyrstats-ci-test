# cmake -B build -DCMAKE_PREFIX_PATH=<the folder of rstats> && cmake --build build
cmake_minimum_required(VERSION 3.21)
project(rstats_examples C CXX)

find_package(rstats REQUIRED)

add_executable(quickstart quickstart.cpp)
target_compile_features(quickstart PRIVATE cxx_std_20)
target_link_libraries(quickstart PRIVATE rstats::rstats)

# The C interface alone
add_executable(c_example c_example.c)
target_link_libraries(c_example PRIVATE rstats::rstats)

# Windows: the DLL next to the program
if(WIN32)
  add_custom_command(TARGET quickstart POST_BUILD
    COMMAND ${CMAKE_COMMAND} -E copy_if_different $<TARGET_FILE:rstats::rstats> $<TARGET_FILE_DIR:quickstart>)
endif()
