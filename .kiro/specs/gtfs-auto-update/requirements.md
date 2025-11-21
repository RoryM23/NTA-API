# Requirements Document

## Introduction

This feature enables automatic daily updates of GTFS (General Transit Feed Specification) data files from Transport for Ireland's real-time data feed. The system SHALL download a zip file containing updated GTFS txt files, extract them to the appropriate directory, and reload the application's in-memory data structures to reflect the new transit schedules and route information.

## Glossary

- **GTFS**: General Transit Feed Specification - a standardized format for public transportation schedules and geographic information
- **GTFS Data Files**: CSV-formatted text files (routes.txt, stops.txt, stop_times.txt, trips.txt) containing transit schedule information
- **Transport for Ireland API**: The external data source providing GTFS real-time data at https://www.transportforireland.ie/transitData/Data/GTFS_Realtime.zip
- **Application**: The Node.js Express API server that serves transit information
- **In-Memory Data Structures**: JavaScript variables (stop_times, routes, stops, planned_trips) that hold parsed GTFS data

## Requirements

### Requirement 1

**User Story:** As a system administrator, I want the GTFS data files to be automatically downloaded daily, so that the API always serves current transit schedule information without manual intervention.

#### Acceptance Criteria

1. WHEN the scheduled update time occurs THEN the Application SHALL initiate a download request to https://www.transportforireland.ie/transitData/Data/GTFS_Realtime.zip
2. WHEN the download completes successfully THEN the Application SHALL save the zip file to a temporary location
3. WHEN the download fails due to network errors THEN the Application SHALL log the error and retry the download after a configurable delay period
4. WHEN the download fails after the maximum retry attempts THEN the Application SHALL log a critical error and maintain the existing GTFS Data Files
5. THE Application SHALL schedule the download to occur once every 24 hours

### Requirement 2

**User Story:** As a system administrator, I want downloaded zip files to be automatically extracted and validated, so that only valid GTFS data replaces the existing files.

#### Acceptance Criteria

1. WHEN a zip file download completes THEN the Application SHALL extract all txt files from the archive
2. WHEN extracting files THEN the Application SHALL verify that routes.txt, stops.txt, stop_times.txt, and trips.txt are present in the archive
3. WHEN any required GTFS Data Files are missing from the archive THEN the Application SHALL log an error and retain the existing GTFS Data Files
4. WHEN all required files are present THEN the Application SHALL validate that each file contains valid CSV data with required headers
5. WHEN file validation fails THEN the Application SHALL log an error with details about the invalid file and retain the existing GTFS Data Files

### Requirement 3

**User Story:** As a system administrator, I want the application to safely replace old GTFS files with new ones, so that data integrity is maintained during updates.

#### Acceptance Criteria

1. WHEN new GTFS Data Files pass validation THEN the Application SHALL create backup copies of the existing files in config/GTFS directory
2. WHEN backup creation succeeds THEN the Application SHALL replace the existing GTFS Data Files with the validated new files
3. WHEN file replacement fails THEN the Application SHALL restore the GTFS Data Files from backup copies
4. WHEN file operations complete successfully THEN the Application SHALL delete temporary files including the downloaded zip and backup files
5. THE Application SHALL ensure atomic file replacement to prevent partial updates

### Requirement 4

**User Story:** As a developer, I want the application to reload GTFS data into memory after updates, so that API endpoints serve the latest schedule information without requiring a server restart.

#### Acceptance Criteria

1. WHEN GTFS Data Files are successfully replaced THEN the Application SHALL reload the In-Memory Data Structures with data from the new files
2. WHEN reloading data THEN the Application SHALL parse routes.txt, stops.txt, stop_times.txt, and trips.txt using the existing CSV parser
3. WHEN data parsing fails THEN the Application SHALL restore the previous In-Memory Data Structures and log the error
4. WHEN data reload completes successfully THEN the Application SHALL log a success message with timestamp and file statistics
5. THE Application SHALL ensure that API endpoints continue serving requests during the reload process without errors

### Requirement 5

**User Story:** As a system administrator, I want comprehensive logging of the update process, so that I can monitor system health and troubleshoot issues.

#### Acceptance Criteria

1. WHEN the update process starts THEN the Application SHALL log the start time and scheduled update frequency
2. WHEN each major step completes THEN the Application SHALL log the step name, status, and timestamp
3. WHEN errors occur THEN the Application SHALL log error details including error type, message, and stack trace
4. WHEN the update process completes THEN the Application SHALL log summary statistics including file sizes and record counts
5. THE Application SHALL write all update-related logs to the existing logs/logs.txt file using the current logging format

### Requirement 6

**User Story:** As a developer, I want the update mechanism to be configurable, so that I can adjust timing and behavior for different deployment environments.

#### Acceptance Criteria

1. THE Application SHALL read the update schedule interval from a configuration file
2. THE Application SHALL read the GTFS zip URL from a configuration file
3. THE Application SHALL read retry attempt limits and delay periods from a configuration file
4. WHEN configuration values are missing THEN the Application SHALL use sensible default values
5. WHEN configuration values are invalid THEN the Application SHALL log a warning and use default values
