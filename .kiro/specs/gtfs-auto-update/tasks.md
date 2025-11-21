# Implementation Plan

- [x] 1. Install required dependencies




  - Add node-fetch, adm-zip, and node-cron to package.json
  - Add fast-check as dev dependency for property-based testing
  - Run npm install to install all packages
  - _Requirements: All (infrastructure)_

- [x] 2. Create GTFS Data Module




  - [x] 2.1 Implement gtfsData.js module with data loading and accessor functions


    - Create module that encapsulates CSV parsing using convert-csv-to-json
    - Implement loadGTFSData() function to parse all four GTFS files
    - Implement accessor functions: getRoutes(), getStops(), getStopTimes(), getTrips()
    - Add error handling for file reading and CSV parsing
    - _Requirements: 4.1, 4.2_
  
  - [x] 2.2 Write property test for data reload consistency





    - **Property 12: Data reload reflects file contents**
    - **Validates: Requirements 4.1, 4.2**
  

  - [x] 2.3 Refactor app.js to use gtfsData module

    - Replace global variables (stop_times, routes, stops, planned_trips) with module imports
    - Update all references to use accessor functions
    - Ensure existing API endpoints continue to work unchanged
    - _Requirements: 4.1, 4.2_
  
  - [x] 2.4 Write unit tests for gtfsData module





    - Test loadGTFSData with valid files
    - Test error handling for missing or invalid files
    - Test accessor functions return correct data
    - _Requirements: 4.1, 4.2, 4.3_

- [x] 3. Implement configuration management





  - [x] 3.1 Extend config.json with GTFS update settings


    - Add gtfs_update section with all required configuration fields
    - Include sensible default values
    - _Requirements: 6.1, 6.2, 6.3_
  
  - [x] 3.2 Create configuration loader with validation and defaults


    - Implement function to load and validate configuration
    - Apply default values for missing configuration
    - Log warnings for invalid configuration values
    - _Requirements: 6.4, 6.5_
  
  - [x] 3.3 Write property test for configuration defaults






    - **Property 17: Configuration defaults**
    - **Validates: Requirements 6.4, 6.5**

- [x] 4. Implement download manager





  - [x] 4.1 Create download function with retry logic


    - Implement downloadZip() function using node-fetch
    - Add retry logic with configurable attempts and delays
    - Implement exponential backoff for retries
    - Save downloaded file to temporary location
    - _Requirements: 1.1, 1.2, 1.3, 1.4_
  
  - [x] 4.2 Add comprehensive error handling and logging


    - Log download start, progress, and completion
    - Handle network errors with appropriate logging
    - Log critical error after max retry attempts
    - _Requirements: 1.3, 1.4, 5.3_
  
  - [x] 4.3 Write property test for successful downloads






    - **Property 2: Successful downloads persist to disk**
    - **Validates: Requirements 1.2**
  
  - [x] 4.4 Write property test for retry behavior






    - **Property 3: Network failures trigger retry with delay**
    - **Validates: Requirements 1.3**
  
  - [x] 4.5 Write unit tests for download manager






    - Test successful download with mocked HTTP
    - Test network error handling
    - Test retry logic and backoff
    - Test max retry failure handling
    - _Requirements: 1.1, 1.2, 1.3, 1.4_

- [x] 5. Implement file manager





  - [x] 5.1 Create zip extraction function


    - Implement extractZip() using adm-zip
    - Extract all txt files to temporary directory
    - Add security checks for path traversal and zip bombs
    - _Requirements: 2.1_
  
  - [x] 5.2 Implement GTFS file validation


    - Create validateGTFSFiles() function
    - Check presence of all four required files
    - Validate CSV structure and required headers for each file
    - Return detailed validation results
    - _Requirements: 2.2, 2.4_
  
  - [x] 5.3 Implement backup and restore functions


    - Create backupFiles() to copy current GTFS files
    - Create rollback() to restore from backup
    - Ensure backup directory is created if needed
    - _Requirements: 3.1, 3.3_
  
  - [x] 5.4 Implement atomic file replacement


    - Create replaceFiles() function
    - Use atomic operations to replace all four files
    - Ensure all-or-nothing replacement (no partial updates)
    - _Requirements: 3.2, 3.5_
  
  - [x] 5.5 Implement cleanup function


    - Create cleanup() to remove temporary files
    - Delete downloaded zip, extracted files, and backups
    - Handle cleanup errors gracefully
    - _Requirements: 3.4_
  
  - [x] 5.6 Write property test for extraction completeness










    - **Property 5: Extraction completeness**
    - **Validates: Requirements 2.1**
  
  - [x] 5.7 Write property test for file validation














    - **Property 6: Required file validation**
    - **Validates: Requirements 2.2, 2.4**
  
  - [x] 5.8 Write property test for validation failure preservation









    - **Property 7: Validation failures preserve existing data**
    - **Validates: Requirements 2.3, 2.5**
  
  - [x] 5.9 Write property test for backup-restore round trip






    - **Property 8: Backup-restore round trip**
    - **Validates: Requirements 3.1, 3.3**
  
  - [x] 5.10 Write property test for atomic replacement






    - **Property 11: Atomic replacement consistency**
    - **Validates: Requirements 3.5**
  
  - [x] 5.11 Write property test for cleanup
    - **Property 10: Cleanup removes temporary files**
    - **Validates: Requirements 3.4**
  
  - [x] 5.12 Write unit tests for file manager






    - Test extraction with various zip files
    - Test validation with valid and invalid files
    - Test backup and restore operations
    - Test file replacement
    - Test cleanup
    - _Requirements: 2.1, 2.2, 2.3, 2.4, 2.5, 3.1, 3.2, 3.3, 3.4, 3.5_

- [x] 6. Implement update orchestrator





  - [x] 6.1 Create main update workflow function


    - Implement performUpdate() that coordinates all steps
    - Call download, extract, validate, backup, replace, reload in sequence
    - Implement comprehensive error handling at each step
    - Implement rollback on failures
    - _Requirements: All_
  
  - [x] 6.2 Integrate data reload into update workflow


    - Call gtfsData.loadGTFSData() after successful file replacement
    - Handle parsing errors with rollback
    - Verify data integrity after reload
    - _Requirements: 4.1, 4.2, 4.3_
  
  - [x] 6.3 Add comprehensive logging throughout workflow


    - Log start time and schedule frequency
    - Log each major step with status and timestamp
    - Log errors with full details (type, message, stack trace)
    - Log completion summary with file sizes and record counts
    - _Requirements: 5.1, 5.2, 5.3, 5.4, 5.5_
  
  - [x] 6.4 Write property test for parse failure recovery
    - **Property 13: Parse failure recovery**
    - **Validates: Requirements 4.3**
  
  - [x] 6.5 Write property test for log completeness
    - **Property 15: Log completeness**
    - **Validates: Requirements 5.1, 5.2, 5.3, 5.4, 5.5**

- [x] 7. Implement update scheduler




  - [x] 7.1 Create scheduler using node-cron


    - Implement startUpdateScheduler() function
    - Read schedule interval from configuration
    - Schedule performUpdate() to run at configured interval
    - Implement stopUpdateScheduler() for graceful shutdown
    - _Requirements: 1.1, 1.5_
  
  - [x] 7.2 Add manual trigger function for testing


    - Implement triggerUpdate() function
    - Allow manual invocation of update process
    - Log manual trigger events
    - _Requirements: 1.1_
  
  - [x] 7.3 Write property test for scheduled downloads
    - **Property 1: Scheduled downloads trigger correctly**
    - **Validates: Requirements 1.1**

  - [x] 7.4 Write property test for schedule interval consistency
    - **Property 4: Schedule interval consistency**
    - **Validates: Requirements 1.5**
  
  - [x] 7.5 Write unit tests for scheduler
    - Test scheduler initialization
    - Test scheduled execution with accelerated timing
    - Test manual trigger
    - Test graceful shutdown
    - _Requirements: 1.1, 1.5_

- [x] 8. Integrate updater with main application




  - [x] 8.1 Import and initialize gtfsUpdater in app.js


    - Require gtfsUpdater module
    - Start update scheduler on application startup
    - Pass configuration to scheduler
    - _Requirements: 1.1, 1.5_
  
  - [x] 8.2 Add graceful shutdown handling


    - Stop scheduler on application shutdown
    - Ensure in-progress updates can complete or rollback
    - _Requirements: All_
  
  - [x] 8.3 Write property test for API availability during updates
    - **Property 14: API availability during updates**
    - **Validates: Requirements 4.5**

- [x] 9. Create temporary directories and update .gitignore





  - Create temp/downloads and temp/backup directories
  - Add temp/ to .gitignore to exclude temporary files
  - Ensure directories have proper permissions
  - _Requirements: 1.2, 3.1_

- [x] 10. Checkpoint - Ensure all tests pass





  - Run all unit tests and verify they pass
  - Run all property-based tests and verify they pass
  - Fix any failing tests
  - Ensure all tests pass, ask the user if questions arise.

- [x] 11. Write integration tests





  - [x] 11.1 Write end-to-end update test



    - Mock HTTP server with GTFS zip file
    - Run complete update cycle
    - Verify files are updated and data is reloaded
    - _Requirements: All_
  
  - [x] 11.2 Write concurrent access test



    - Start update process
    - Send API requests during update
    - Verify requests succeed without errors
    - _Requirements: 4.5_
  
  - [x] 11.3 Write error recovery test




    - Simulate various failure scenarios
    - Verify rollback works correctly
    - Verify existing data is preserved
    - _Requirements: 2.3, 2.5, 3.3, 4.3_

- [x] 12. Documentation and final verification





  - [x] 12.1 Update README with setup instructions


    - Document new configuration options
    - Explain update mechanism
    - Provide troubleshooting guidance
    - _Requirements: 6.1, 6.2, 6.3_
  


  - [ ] 12.2 Verify all requirements are met



    - Review each requirement against implementation
    - Test manual trigger functionality
    - Verify logging output format
    - _Requirements: All_

- [x] 13. Final Checkpoint - Ensure all tests pass





  - Run all tests and fix any failures
  - Ensure all tests pass, ask the user if questions arise.
