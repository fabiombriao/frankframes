execute_process(COMMAND "${PROBE}" --wrong-slice RESULT_VARIABLE result ERROR_VARIABLE error)
if(NOT result STREQUAL "1" OR NOT error MATCHES "FAIL: NV12 diagnostic mismatch")
  message(FATAL_ERROR "Wrong-slice diagnostic failed unexpectedly: ${result} ${error}")
endif()
