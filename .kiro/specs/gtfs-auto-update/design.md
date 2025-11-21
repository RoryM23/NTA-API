# Design Document: GTFS Auto-Update

## Overview

This feature implements an automated daily update mechanism for GTFS data files. The system will download a zip archive from Transport for Ireland, validate and extract the contents, safely replace existing files, and reload the data into memory without requiring server restarts. The design emphasizes reliability, data integrity, and minimal service disruption.

## Architecture

The update mechanism will be implemented as a separate module (`gtfsUpdater.js`) that integrates with the existing Express application. The architecture follows these principles:

1. **Separation of Concerns**: Update logic is isolated from API endpoint logic
2. **Fail-Safe Design**: Multiple validation checkpoints prevent corrupt data from being loaded
3. **Atomic Operations**: File replacements use atomic operations to prevent partial updates
4. **Non-Blocking**: Update operations run asynchronously without blocking API requests

### Component Diagram

```
┌─────────────────────────────────────────────────────────────┐
│                        app.js                                │
│  ┌────────────────────────────────────────────────────────┐ │
│  │  Express API Endpoints                                  │ │
│  │  - /trips/:route                                        │ │
│  │  - /stops/:code                                         │ │
│  └────────────────────────────────────────────────────────┘ │
│                           │                                  │
│                           │ uses                             │
│                           ▼                                  │
│  ┌────────────────────────────────────────────────────────┐ │
│  │  GTFS Data Module (new)                                │ │
│  │  - loadGTFSData()                                       │ │
│  │  - getRoutes(), getStops(), getStopTimes(), getTrips() │ │
│  └────────────────────────────────────────────────────────┘ │
│                           ▲                                  │
└───────────────────────────┼──────────────────────────────────┘
                            │ updates
┌───────────────────────────┼──────────────────────────────────┐
│                  gtfsUpdater.js (new)                        │
│  ┌────────────────────────────────────────────────────────┐ │
│  │  Update Scheduler                                       │ │
│  │  - scheduleUpdates()                                    │ │
│  └────────────────────────────────────────────────────────┘ │
│  ┌────────────────────────────────────────────────────────┐ │
│  │  Download Manager                                       │ │
│  │  - downloadZip()                                        │ │
│  │  - retryWithBackoff()                                   │ │
│  └────────────────────────────────────────────────────────┘ │
│  ┌────────────────────────────────────────────────────────┐ │
│  │  File Manager                                           │ │
│  │  - extractZip()                                         │ │
│  │  - validateFiles()                                      │ │
│  │  - backupFiles()                                        │ │
│  │  - replaceFiles()                                       │ │
│  │  - rollback()                                           │ │
│  └────────────────────────────────────────────────────────┘ │
└──────────────────────────────────────────────────────────────┘
```

## Components and Interfaces

### 1. GTFS Data Module (`gtfsData.js`)

A new module that encapsulates GTFS data loading and access, replacing the global variables in app.js.

**Interface:**
```javascript
// Load or reload GTFS data from files
function loadGTFSData(gtfsDirectory = './config/GTFS')

// Accessor functions
function getRoutes()
function getStops()
function getStopTimes()
function getTrips()
```

**Responsibilities:**
- Parse CSV files into JSON using the existing `convert-csv-to-json` library
- Maintain in-memory data structures
- Provide thread-safe access to data during reloads
- Handle parsing errors gracefully

### 2. GTFS Updater Module (`gtfsUpdater.js`)

The main update orchestration module.

**Interface:**
```javascript
// Initialize and start the update scheduler
function startUpdateScheduler(config)

// Manually trigger an update (for testing/admin)
function triggerUpdate()

// Stop the scheduler (for graceful shutdown)
function stopUpdateScheduler()
```

**Internal Components:**

#### Download Manager
```javascript
async function downloadZip(url, retryConfig)
// Returns: { success: boolean, filePath: string, error?: Error }
```

#### File Manager
```javascript
async function extractZip(zipPath, extractPath)
async function validateGTFSFiles(directory)
async function backupFiles(sourceDir, backupDir)
async function replaceFiles(sourceDir, targetDir)
async function rollback(backupDir, targetDir)
async function cleanup(tempDir, backupDir)
```

#### Update Orchestrator
```javascript
async function performUpdate(config)
// Coordinates the entire update workflow
```

### 3. Configuration Module

Extend the existing `config/config.json` to include update settings.

**Configuration Schema:**
```json
{
  "api_key": "existing_key",
  "gtfs_update": {
    "enabled": true,
    "url": "https://www.transportforireland.ie/transitData/Data/GTFS_Realtime.zip",
    "schedule_interval_hours": 24,
    "retry_attempts": 3,
    "retry_delay_seconds": 300,
    "gtfs_directory": "./config/GTFS",
    "temp_directory": "./temp",
    "backup_directory": "./temp/backup"
  }
}
```

## Data Models

### Update Status Object
```javascript
{
  status: 'success' | 'failed' | 'in_progress',
  startTime: Date,
  endTime: Date,
  filesUpdated: string[],
  recordCounts: {
    routes: number,
    stops: number,
    stop_times: number,
    trips: number
  },
  error?: {
    message: string,
    stack: string,
    phase: 'download' | 'extract' | 'validate' | 'replace' | 'reload'
  }
}
```

### Validation Result Object
```javascript
{
  valid: boolean,
  files: {
    'routes.txt': { present: boolean, valid: boolean, error?: string },
    'stops.txt': { present: boolean, valid: boolean, error?: string },
    'stop_times.txt': { present: boolean, valid: boolean, error?: string },
    'trips.txt': { present: boolean, valid: boolean, error?: string }
  }
}
```

## Data Flow

### Update Process Flow

```
1. Scheduler triggers update
   ↓
2. Download zip file with retry logic
   ↓
3. Extract to temporary directory
   ↓
4. Validate extracted files
   ├─ Check file presence
   ├─ Validate CSV structure
   └─ Verify required headers
   ↓
5. Backup current files
   ↓
6. Replace files atomically
   ↓
7. Reload data into memory
   ├─ Parse new files
   ├─ Update in-memory structures
   └─ Verify data integrity
   ↓
8. Cleanup temporary files
   ↓
9. Log success and statistics

Error at any step:
   ↓
   Rollback changes
   ↓
   Log error details
   ↓
   Retain existing data
```

## Correctness Properties

*A property is a characteristic or behavior that should hold true across all valid executions of a system—essentially, a formal statement about what the system should do. Properties serve as the bridge between human-readable specifications and machine-verifiable correctness guarantees.*


### Property 1: Scheduled downloads trigger correctly
*For any* configured schedule interval, when the scheduled time occurs, the system should initiate a download request to the configured GTFS URL.
**Validates: Requirements 1.1**

### Property 2: Successful downloads persist to disk
*For any* successful download, the zip file should be saved to the temporary location and be readable.
**Validates: Requirements 1.2**

### Property 3: Network failures trigger retry with delay
*For any* network error during download, the system should log the error and retry after the configured delay period.
**Validates: Requirements 1.3**

### Property 4: Schedule interval consistency
*For any* configured interval, the time between consecutive scheduled update attempts should match the configured interval.
**Validates: Requirements 1.5**

### Property 5: Extraction completeness
*For any* valid zip archive, all txt files present in the archive should be extracted to the target directory.
**Validates: Requirements 2.1**

### Property 6: Required file validation
*For any* extracted directory, the validation should verify presence of routes.txt, stops.txt, stop_times.txt, and trips.txt, and validate CSV structure with required headers.
**Validates: Requirements 2.2, 2.4**

### Property 7: Validation failures preserve existing data
*For any* validation failure (missing files or invalid CSV), the existing GTFS data files should remain unchanged and an error should be logged.
**Validates: Requirements 2.3, 2.5**

### Property 8: Backup-restore round trip
*For any* set of GTFS files, creating a backup and then restoring from that backup should result in files identical to the originals.
**Validates: Requirements 3.1, 3.3**

### Property 9: File replacement completeness
*For any* validated new file set, after successful replacement, the target directory should contain files identical to the validated new files.
**Validates: Requirements 3.2**

### Property 10: Cleanup removes temporary files
*For any* successful update operation, all temporary files (downloaded zip, extracted files, backups) should be removed from the filesystem.
**Validates: Requirements 3.4**

### Property 11: Atomic replacement consistency
*For any* file replacement operation, either all four GTFS files should be replaced or none should be replaced (no partial updates).
**Validates: Requirements 3.5**

### Property 12: Data reload reflects file contents
*For any* successfully replaced GTFS files, the in-memory data structures should contain data that matches the contents of the new files.
**Validates: Requirements 4.1, 4.2**

### Property 13: Parse failure recovery
*For any* parsing failure during reload, the in-memory data structures should remain unchanged from their pre-reload state.
**Validates: Requirements 4.3**

### Property 14: API availability during updates
*For any* update operation in progress, API endpoints should continue to respond successfully to requests without errors.
**Validates: Requirements 4.5**

### Property 15: Log completeness
*For any* update operation, the log file should contain entries for: start time with schedule frequency, each major step with status and timestamp, any errors with full details, and completion summary with statistics.
**Validates: Requirements 5.1, 5.2, 5.3, 5.4, 5.5**

### Property 16: Configuration loading
*For any* valid configuration file, the system should use the configured values for schedule interval, URL, and retry settings.
**Validates: Requirements 6.1, 6.2, 6.3**

### Property 17: Configuration defaults
*For any* missing or invalid configuration value, the system should use a sensible default value and log a warning for invalid values.
**Validates: Requirements 6.4, 6.5**

## Error Handling

### Error Categories and Responses

1. **Network Errors** (download failures)
   - Log error with details
   - Retry with exponential backoff up to max attempts
   - On final failure: log critical error, maintain existing data

2. **File System Errors** (extraction, backup, replacement failures)
   - Log error with file operation details
   - Attempt rollback if in replacement phase
   - Maintain existing data and state

3. **Validation Errors** (missing files, invalid CSV)
   - Log detailed validation failure information
   - Reject update, maintain existing data
   - Clean up temporary files

4. **Parsing Errors** (CSV parsing during reload)
   - Log parsing error with file and line information
   - Restore previous in-memory data
   - Rollback file changes if possible

5. **Configuration Errors** (missing or invalid config)
   - Log warning with specific config issue
   - Use default values
   - Continue operation with defaults

### Rollback Strategy

The system implements a multi-level rollback strategy:

1. **Pre-Validation Phase**: If errors occur before validation, simply clean up temporary files
2. **Post-Validation, Pre-Replacement**: Clean up temporary files, no rollback needed
3. **During Replacement**: Restore from backup copies
4. **During Reload**: Restore previous in-memory data, optionally rollback files

### Error Logging Format

All errors will follow the existing logging format in the application:
```
${Date(timestamp)}: -E- [Phase]: Error message
Stack trace (if available)
```

## Testing Strategy

### Unit Testing

Unit tests will verify individual components in isolation:

1. **Download Manager Tests**
   - Test successful downloads
   - Test network error handling
   - Test retry logic with mocked delays
   - Test timeout handling

2. **File Manager Tests**
   - Test zip extraction
   - Test file validation logic
   - Test backup creation
   - Test file replacement
   - Test rollback operations
   - Test cleanup

3. **Configuration Tests**
   - Test config loading
   - Test default value application
   - Test invalid config handling

4. **Data Loader Tests**
   - Test CSV parsing
   - Test data structure updates
   - Test error recovery

### Property-Based Testing

Property-based tests will verify the correctness properties defined above using a JavaScript PBT library. We will use **fast-check** (https://github.com/dubzzz/fast-check) as the property-based testing framework for JavaScript/Node.js.

**Configuration:**
- Each property test will run a minimum of 100 iterations
- Tests will use fast-check's built-in generators and custom generators for GTFS data
- Each test will be tagged with a comment referencing the design document property

**Test Tagging Format:**
```javascript
// Feature: gtfs-auto-update, Property 1: Scheduled downloads trigger correctly
```

**Key Property Tests:**

1. **File Operations**: Generate random valid GTFS files, test backup-restore round trips
2. **Validation**: Generate various CSV files (valid/invalid), test validation logic
3. **Atomicity**: Test file replacement with simulated interruptions
4. **Data Consistency**: Generate random GTFS data, verify reload produces matching in-memory structures
5. **Configuration**: Generate various config objects, verify correct handling

### Integration Testing

Integration tests will verify the complete update workflow:

1. **End-to-End Update**: Test complete update cycle with mock HTTP server
2. **Concurrent Access**: Test API requests during update operations
3. **Error Recovery**: Test various failure scenarios and verify rollback
4. **Scheduler Integration**: Test scheduling mechanism with accelerated timing

### Testing Dependencies

Required npm packages:
- `fast-check`: Property-based testing framework
- `jest` or `mocha`: Test runner
- `nock`: HTTP mocking for download tests
- `mock-fs`: File system mocking for unit tests

## Implementation Notes

### Dependencies

New npm packages required:
- `node-fetch`: For HTTP downloads (if not using native fetch)
- `adm-zip`: For zip file extraction
- `node-schedule` or `node-cron`: For scheduling updates
- `fast-check`: For property-based testing (dev dependency)

### File Structure

```
project/
├── app.js (modified)
├── gtfsData.js (new)
├── gtfsUpdater.js (new)
├── config/
│   ├── config.json (modified)
│   └── GTFS/
│       ├── routes.txt
│       ├── stops.txt
│       ├── stop_times.txt
│       └── trips.txt
├── temp/ (new, gitignored)
│   ├── downloads/
│   └── backup/
├── logs/
│   └── logs.txt
└── tests/ (new)
    ├── unit/
    ├── property/
    └── integration/
```

### Backward Compatibility

The refactoring to use `gtfsData.js` module will require changes to `app.js`:
- Replace global variables with module imports
- Update all references to use accessor functions
- Maintain existing API endpoint behavior

### Performance Considerations

1. **Non-Blocking Updates**: Use async/await throughout to prevent blocking
2. **Memory Efficiency**: Stream large files when possible
3. **Atomic Data Swapping**: Use a double-buffer pattern for in-memory data to allow instant switching
4. **Download Optimization**: Consider using streaming downloads for large zip files

### Security Considerations

1. **HTTPS Verification**: Verify SSL certificates when downloading
2. **File Path Validation**: Prevent directory traversal attacks during extraction
3. **File Size Limits**: Implement maximum file size checks
4. **Zip Bomb Protection**: Limit extraction size and file count

## Deployment Considerations

1. **Initial Deployment**: Ensure existing GTFS files are present before first run
2. **Configuration**: Update config.json with appropriate settings for environment
3. **Permissions**: Ensure write permissions for temp and GTFS directories
4. **Monitoring**: Set up alerts for critical update failures
5. **Manual Trigger**: Provide mechanism to manually trigger updates for testing

## Future Enhancements

1. **Differential Updates**: Only reload changed data
2. **Update Notifications**: Webhook or email notifications on update status
3. **Multiple Data Sources**: Support for multiple GTFS feeds
4. **Data Versioning**: Keep history of previous GTFS versions
5. **Health Checks**: Expose update status via API endpoint
