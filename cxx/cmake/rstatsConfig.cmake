# find_package(rstats) -> the target rstats::rstats
if(NOT TARGET rstats::rstats)
  get_filename_component(_rstats_root "${CMAKE_CURRENT_LIST_DIR}/../../.." ABSOLUTE)
  add_library(rstats::rstats SHARED IMPORTED)
  set_target_properties(rstats::rstats PROPERTIES
    INTERFACE_INCLUDE_DIRECTORIES "${_rstats_root}/include"
    INTERFACE_COMPILE_FEATURES cxx_std_17)
  if(WIN32)
    set_target_properties(rstats::rstats PROPERTIES
      IMPORTED_LOCATION "${_rstats_root}/bin/rstats.dll"
      IMPORTED_IMPLIB "${_rstats_root}/lib/rstats.lib")
  elseif(APPLE)
    set_target_properties(rstats::rstats PROPERTIES IMPORTED_LOCATION "${_rstats_root}/lib/librstats.0.dylib")
  else()
    set_target_properties(rstats::rstats PROPERTIES IMPORTED_LOCATION "${_rstats_root}/lib/librstats.so.0")
  endif()
  unset(_rstats_root)
endif()
