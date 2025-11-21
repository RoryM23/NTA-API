# Design Document: Code Refactoring

## Overview

This design outlines a comprehensive refactoring of the GTFS Transit API codebase to improve maintainability, testability, and adherence to software engineering best practices. The refactoring will reorganize the file structure following a layered architecture pattern (routes → controllers → services → data), extract reusable utilities, implement centralized error handling, and establish clear module boundaries. All existing functionality will be preserved while improving code organization and developer experience.

## Architecture

The refactored application will follow a layered architecture with clear separation of concerns:

```
┌─────────────────────────────────────────────────────────────┐
│                     HTTP Layer (Express)                     │
│  ┌────────────────────────────────────────────────────────┐ │
│  │  Routes (src/routes/)                                   │ │
│  │  - Define URL patterns and HTTP methods                │ │
│  │  - Delegate to controllers                             │ │
│  └────────────────────────────────────────────────────────┘ │
└───────────────────────────┬─────────────────────────────────┘
                            │
┌───────────────────────────▼─────────────────────────────────┐
│                    Controller Layer                          │
│  ┌────────────────────────────────────────────────────────┐ │
│  │  Controllers (src/controllers/)                        │ │
│  │  - Handle HTTP request/response                        │ │
│  │  - Validate input                                      │ │
│  │  - Format responses                                    │ │
│  │  - Delegate business logic to services                │ │
│  └────────────────────────────────────────────────────────┘ │
└───────────────────────────┬─────────────────────────────────┘
                            │
┌───────────────────────────▼─────────────────────────────────┐
│                     Service Layer                            │
│  ┌────────────────────────────────────────────────────────┐ │
│  │  Services (src/services/)                              │ │
│  │  - Business logic                                      │ │
│  │  - Data processing                                     │ │
│  │  - Orchestration                                       │ │
│  │  - Independent of HTTP concerns                       │ │
│  └────────────────────────────────────────────────────────┘ │
└───────────────────────────┬─────────────────────────────────┘
                            │
┌───────────────────────────▼─────────────────────────────────┐
│                      Data Layer                              │
│  ┌────────────────────────────────────────────────────────┐ │
│  │  Data Access (src/data/)                               │ │
│  │  - GTFS data loading                                   │ │
│  │  - Data queries                                        │ │
│  │  - File operations                                     │ │
│  └────────────────────────────────────────────────────────┘ │
└──────────────────────────────────────────────────────────────┘

Cross-cutting Concerns:
┌──────────────────────────────────────────────────────────────┐
│  Utilities (src/utils/)                                      │
│  - Time calculations, formatting, validation                │
└──────────────────────────────────────────────────────────────┘
┌──────────────────────────────────────────────────────────────┐
│  Middleware (src/middleware/)                                │
│  - Error handling, logging, validation                      │
└──────────────────────────────────────────────────────────────┘
┌──────────────────────────────────────────────────────────────┐
│  Configuration (src/config/)                                 │
│  - Configuration loading and validation                     │
└──────────────────────────────────────────────────────────────┘
```

## Components and Interfaces

### New Directory Structure

```
project/
├── src/
│   ├── routes/
│   │   ├── index.js                    # Route aggregator
│   │   ├── transit.routes.js           # Transit API routes
│   │   └── health.routes.js            # Health check routes (optional)
│   ├── controllers/
│   │   └── transit.controller.js       # Transit API controllers
│   ├── services/
│   │   ├── transit.service.js          # Transit business logic
│   │   ├── gtfs/
│   │   │   ├── gtfs-data.service.js    # GTFS data access
│   │   │   ├── gtfs-updater.service.js # Update orchestration
│   │   │   ├── download.service.js     # Download management
│   │   │   └── file.service.js         # File operations
│   │   └── realtime.service.js         # Real-time API integration
│   ├── middleware/
│   │   ├── error-handler.js            # Centralized error handling
│   │   └── logger.js                   # Request logging
│   ├── utils/
│   │   ├── time.utils.js               # Time calculations
│   │   ├── format.utils.js             # Data formatting
│   │   └── validation.utils.js         # Input validation
│   ├── config/
│   │   ├── index.js                    # Configuration loader
│   │   └── defaults.js                 # Default configuration
│   ├── models/
│   │   └── errors.js                   # Custom error classes
│   └── app.js                          # Express app setup
├── config/
│   ├── config.json                     # Application configuration
│   └── GTFS/                           # GTFS data files
├── tests/                              # Test files (unchanged)
├── logs/                               # Log files
├── temp/                               # Temporary files
├── index.js                            # Application entry point
└── package.json
```

### 1. Application Entry Point (index.js)

**Purpose:** Minimal entry point that starts the application

**Interface:**
```javascript
// index.js - Application entry point
const app = require('./src/app');
const config = require('./src/config');

const PORT = config.server.port || 3000;
const server = app.listen(PORT, () => {
    console.log(`Server running on port ${PORT}`);
});

// Graceful shutdown
process.on('SIGTERM', () => gracefulShutdown('SIGTERM'));
process.on('SIGINT', () => gracefulShutdown('SIGINT'));

function gracefulShutdown(signal) {
    console.log(`${signal} received, starting graceful shutdown`);
    server.close(() => {
        console.log('Server closed, exiting process');
        process.exit(0);
    });
    
    setTimeout(() => {
        console.log('Graceful shutdown timeout, forcing exit');
        process.exit(1);
    }, 30000);
}
```

### 2. Express Application Setup (src/app.js)

**Purpose:** Configure Express app, register middleware and routes

**Interface:**
```javascript
// src/app.js
const express = require('express');
const routes = require('./routes');
const errorHandler = require('./middleware/error-handler');
const logger = require('./middleware/logger');
const gtfsUpdater = require('./services/gtfs/gtfs-updater.service');
const gtfsData = require('./services/gtfs/gtfs-data.service');
const config = require('./config');

const app = express();

// Middleware
app.use(express.json());
app.use(logger);

// Initialize GTFS data
gtfsData.loadGTFSData();

// Start GTFS updater
gtfsUpdater.startUpdateScheduler(config.gtfsUpdate);

// Routes
app.use('/api', routes);

// Error handling (must be last)
app.use(errorHandler);

module.exports = app;
```

### 3. Routes Layer (src/routes/)

**Purpose:** Define URL patterns and HTTP methods, delegate to controllers

**Interface:**
```javascript
// src/routes/index.js
const express = require('express');
const transitRoutes = require('./transit.routes');

const router = express.Router();

router.use('/', transitRoutes);

module.exports = router;

// src/routes/transit.routes.js
const express = require('express');
const transitController = require('../controllers/transit.controller');

const router = express.Router();

router.get('/trips/:route', transitController.getTripsByRoute);
router.get('/stops/:code', transitController.getStopArrivals);

module.exports = router;
```

### 4. Controller Layer (src/controllers/)

**Purpose:** Handle HTTP concerns, validate input, format responses

**Interface:**
```javascript
// src/controllers/transit.controller.js

/**
 * Get real-time trip information for a route
 * @param {Request} req - Express request
 * @param {Response} res - Express response
 * @param {Function} next - Express next middleware
 */
async function getTripsByRoute(req, res, next) {
    try {
        const route = req.params.route.toUpperCase();
        
        const trips = await transitService.getTripsByRoute(route);
        
        if (trips.length === 0) {
            return res.status(202).json({ message: 'No trips found for route' });
        }
        
        return res.status(200).json(trips);
    } catch (error) {
        next(error);
    }
}

/**
 * Get real-time arrival information for a stop
 * @param {Request} req - Express request
 * @param {Response} res - Express response
 * @param {Function} next - Express next middleware
 */
async function getStopArrivals(req, res, next) {
    try {
        const stopCode = req.params.code.toUpperCase();
        
        const arrivals = await transitService.getStopArrivals(stopCode);
        
        if (arrivals.length === 0) {
            return res.status(202).json({ message: 'No arrivals found for stop' });
        }
        
        return res.status(200).json(arrivals);
    } catch (error) {
        next(error);
    }
}

module.exports = {
    getTripsByRoute,
    getStopArrivals
};
```

### 5. Service Layer (src/services/)

**Purpose:** Business logic, data processing, orchestration

**Interface:**
```javascript
// src/services/transit.service.js

/**
 * Get real-time trip information for a route
 * @param {string} routeShortName - Route short name (e.g., "46A")
 * @returns {Promise<Array>} Array of trip objects
 */
async function getTripsByRoute(routeShortName) {
    // Get route info from GTFS data
    const routeInfo = await gtfsDataService.getRouteByShortName(routeShortName);
    
    if (!routeInfo) {
        throw new NotFoundError(`Route not found: ${routeShortName}`);
    }
    
    // Fetch real-time data
    const realtimeData = await realtimeService.fetchGTFSRealtime();
    
    // Filter trips for this route
    const trips = filterTripsByRoute(realtimeData, routeInfo);
    
    return trips;
}

/**
 * Get real-time arrival information for a stop
 * @param {string} stopCode - Stop code
 * @returns {Promise<Array>} Array of arrival objects
 */
async function getStopArrivals(stopCode) {
    // Get stop info from GTFS data
    const stopInfo = await gtfsDataService.getStopByCode(stopCode);
    
    if (!stopInfo) {
        throw new NotFoundError(`Stop not found: ${stopCode}`);
    }
    
    // Get planned departures
    const plannedDepartures = await gtfsDataService.getPlannedDepartures(stopInfo);
    
    // Fetch real-time data
    const realtimeData = await realtimeService.fetchGTFSRealtime();
    
    // Merge real-time with planned
    const arrivals = mergeRealtimeWithPlanned(realtimeData, stopInfo, plannedDepartures);
    
    // Add current time
    arrivals.push(timeUtils.getCurrentTimeString());
    
    return arrivals;
}

module.exports = {
    getTripsByRoute,
    getStopArrivals
};
```

### 6. GTFS Services (src/services/gtfs/)

**Purpose:** GTFS-specific functionality grouped together

**Modules:**
- `gtfs-data.service.js` - Data access and queries
- `gtfs-updater.service.js` - Update orchestration
- `download.service.js` - Download management
- `file.service.js` - File operations

### 7. Utilities (src/utils/)

**Purpose:** Reusable helper functions

**Interface:**
```javascript
// src/utils/time.utils.js

/**
 * Calculate minutes until departure
 * @param {string} operatingDay - Operating day (YYYY-MM-DD)
 * @param {string} departureTime - Departure time (HH:MM)
 * @returns {number} Minutes until departure
 */
function calculateMinutesToDeparture(operatingDay, departureTime) {
    const departureDateTime = new Date(`${operatingDay}T${departureTime}`);
    const now = new Date();
    return Math.floor((departureDateTime - now) / 60000);
}

/**
 * Format minutes to user-friendly string
 * @param {number} minutes - Minutes until departure
 * @returns {string} Formatted string ("now" or "X min")
 */
function formatMinutesToString(minutes) {
    return minutes === 0 ? 'now' : `${minutes} min`;
}

/**
 * Get current time as formatted string
 * @returns {string} Current time (HH:MM)
 */
function getCurrentTimeString() {
    const now = new Date();
    const hours = String(now.getHours()).padStart(2, '0');
    const minutes = String(now.getMinutes()).padStart(2, '0');
    return `${hours}:${minutes}`;
}

/**
 * Handle GTFS times that extend past midnight (e.g., 25:30:00)
 * @param {string} gtfsTime - GTFS time string
 * @param {string} baseDate - Base date (YYYY-MM-DD)
 * @returns {object} { date: string, time: string }
 */
function normalizeGTFSTime(gtfsTime, baseDate) {
    const hour = parseInt(gtfsTime.substr(0, 2));
    
    if (hour >= 24) {
        const normalizedHour = hour - 24;
        const normalizedTime = `${String(normalizedHour).padStart(2, '0')}${gtfsTime.substr(2, 3)}`;
        
        // Increment date
        const date = new Date(baseDate);
        date.setDate(date.getDate() + 1);
        const nextDay = date.toISOString().split('T')[0];
        
        return { date: nextDay, time: normalizedTime };
    }
    
    return { date: baseDate, time: gtfsTime.substr(0, 5) };
}

module.exports = {
    calculateMinutesToDeparture,
    formatMinutesToString,
    getCurrentTimeString,
    normalizeGTFSTime
};

// src/utils/format.utils.js

/**
 * Format trip data for API response
 * @param {Array} trips - Array of trip objects
 * @returns {Array} Formatted trips
 */
function formatTripsForResponse(trips) {
    return trips.map(trip => ({
        ...trip,
        mins_to_departure: formatMinutesToString(trip.mins_to_departure)
    }));
}

module.exports = {
    formatTripsForResponse
};
```

### 8. Middleware (src/middleware/)

**Purpose:** Cross-cutting concerns

**Interface:**
```javascript
// src/middleware/error-handler.js

const { AppError } = require('../models/errors');

/**
 * Centralized error handling middleware
 * @param {Error} err - Error object
 * @param {Request} req - Express request
 * @param {Response} res - Express response
 * @param {Function} next - Express next middleware
 */
function errorHandler(err, req, res, next) {
    const timestamp = new Date().toISOString();
    
    // Log error
    console.error(`${timestamp}: -E- ${err.message}`);
    if (err.stack) {
        console.error(`${timestamp}: -E- ${err.stack}`);
    }
    
    // Handle known error types
    if (err instanceof AppError) {
        return res.status(err.statusCode).json({
            error: err.message,
            code: err.code
        });
    }
    
    // Handle unknown errors
    return res.status(500).json({
        error: 'Internal server error',
        message: process.env.NODE_ENV === 'development' ? err.message : undefined
    });
}

module.exports = errorHandler;

// src/middleware/logger.js

/**
 * Request logging middleware
 * @param {Request} req - Express request
 * @param {Response} res - Express response
 * @param {Function} next - Express next middleware
 */
function logger(req, res, next) {
    const timestamp = new Date().toISOString();
    console.log(`${timestamp}: -I- ${req.method} ${req.path}`);
    next();
}

module.exports = logger;
```

### 9. Error Models (src/models/errors.js)

**Purpose:** Custom error classes

**Interface:**
```javascript
// src/models/errors.js

/**
 * Base application error class
 */
class AppError extends Error {
    constructor(message, statusCode, code) {
        super(message);
        this.statusCode = statusCode;
        this.code = code;
        this.name = this.constructor.name;
        Error.captureStackTrace(this, this.constructor);
    }
}

/**
 * Not found error (404)
 */
class NotFoundError extends AppError {
    constructor(message = 'Resource not found') {
        super(message, 404, 'NOT_FOUND');
    }
}

/**
 * Validation error (400)
 */
class ValidationError extends AppError {
    constructor(message = 'Validation failed') {
        super(message, 400, 'VALIDATION_ERROR');
    }
}

/**
 * External service error (502)
 */
class ExternalServiceError extends AppError {
    constructor(message = 'External service error') {
        super(message, 502, 'EXTERNAL_SERVICE_ERROR');
    }
}

module.exports = {
    AppError,
    NotFoundError,
    ValidationError,
    ExternalServiceError
};
```

### 10. Configuration (src/config/)

**Purpose:** Centralized configuration management

**Interface:**
```javascript
// src/config/index.js

const fs = require('fs');
const path = require('path');
const defaults = require('./defaults');

/**
 * Load and merge configuration
 * @returns {object} Complete configuration object
 */
function loadConfig() {
    const configPath = path.join(__dirname, '../../config/config.json');
    
    let fileConfig = {};
    try {
        const configFile = fs.readFileSync(configPath, 'utf8');
        fileConfig = JSON.parse(configFile);
    } catch (error) {
        console.warn(`Warning: Could not load config file: ${error.message}`);
    }
    
    // Merge with defaults
    const config = {
        server: {
            port: process.env.PORT || defaults.server.port
        },
        api: {
            key: fileConfig.api_key || process.env.API_KEY
        },
        gtfsUpdate: mergeGTFSUpdateConfig(fileConfig.gtfs_update || {})
    };
    
    return config;
}

/**
 * Merge GTFS update configuration with defaults
 * @param {object} userConfig - User configuration
 * @returns {object} Merged configuration
 */
function mergeGTFSUpdateConfig(userConfig) {
    return {
        enabled: userConfig.enabled !== undefined ? userConfig.enabled : defaults.gtfsUpdate.enabled,
        url: userConfig.url || defaults.gtfsUpdate.url,
        scheduleIntervalHours: userConfig.schedule_interval_hours || defaults.gtfsUpdate.scheduleIntervalHours,
        retryAttempts: userConfig.retry_attempts || defaults.gtfsUpdate.retryAttempts,
        retryDelaySeconds: userConfig.retry_delay_seconds || defaults.gtfsUpdate.retryDelaySeconds,
        gtfsDirectory: userConfig.gtfs_directory || defaults.gtfsUpdate.gtfsDirectory,
        tempDirectory: userConfig.temp_directory || defaults.gtfsUpdate.tempDirectory,
        backupDirectory: userConfig.backup_directory || defaults.gtfsUpdate.backupDirectory
    };
}

module.exports = loadConfig();

// src/config/defaults.js

module.exports = {
    server: {
        port: 3000
    },
    gtfsUpdate: {
        enabled: true,
        url: "https://www.transportforireland.ie/transitData/Data/GTFS_Realtime.zip",
        scheduleIntervalHours: 24,
        retryAttempts: 3,
        retryDelaySeconds: 300,
        gtfsDirectory: "./config/GTFS",
        tempDirectory: "./temp",
        backupDirectory: "./temp/backup"
    }
};
```

## Data Models

### Configuration Object
```javascript
{
    server: {
        port: number
    },
    api: {
        key: string
    },
    gtfsUpdate: {
        enabled: boolean,
        url: string,
        scheduleIntervalHours: number,
        retryAttempts: number,
        retryDelaySeconds: number,
        gtfsDirectory: string,
        tempDirectory: string,
        backupDirectory: string
    }
}
```

### Trip Response Object
```javascript
{
    trip_id: string,
    route_id: string,
    route_short_name: string,
    route_long_name: string,
    direction_id: number,
    stop_time_update: Array<{
        stop_id: string,
        arrival: { time: number, delay: number },
        departure: { time: number, delay: number }
    }>
}
```

### Arrival Response Object
```javascript
{
    trip_id: string,
    stop_id: string,
    route_id: string,
    route_name: string,
    operating_day: string,
    departure_time: string,
    mins_to_departure: string,
    stop_headsign: string,
    real_time: boolean
}
```

## Correctness Properties

*A property is a characteristic or behavior that should hold true across all valid executions of a system—essentially, a formal statement about what the system should do. Properties serve as the bridge between human-readable specifications and machine-verifiable correctness guarantees.*

### Property 1: Route handler delegation
*For any* API request, the route handler should delegate business logic to service layer functions and only handle HTTP-specific concerns.
**Validates: Requirements 2.1, 2.2, 2.3**

### Property 2: Service layer HTTP independence
*For any* service function, it should not depend on Express request or response objects.
**Validates: Requirements 2.3, 2.4**

### Property 3: Module export consistency
*For any* module, only functions intended for external use should be exported via module.exports.
**Validates: Requirements 6.1, 6.2, 6.3**

### Property 4: Utility function purity
*For any* utility function, given the same inputs, it should always return the same output without side effects.
**Validates: Requirements 5.5**

### Property 5: Error handling consistency
*For any* error thrown in routes or services, it should be caught and processed by the centralized error handling middleware.
**Validates: Requirements 4.1, 4.2**

### Property 6: Configuration validation
*For any* missing or invalid configuration value, the system should use default values and log warnings.
**Validates: Requirements 7.3, 7.4**

### Property 7: Functional equivalence
*For any* API endpoint, the refactored version should return responses identical to the original implementation.
**Validates: Requirements 10.1, 10.2**

### Property 8: File organization consistency
*For any* source file, it should be located in the directory corresponding to its architectural layer (routes, controllers, services, etc.).
**Validates: Requirements 1.1, 1.2, 1.3**

### Property 9: Naming convention consistency
*For any* file, function, or variable, it should follow the established naming conventions (camelCase for functions, kebab-case for files, etc.).
**Validates: Requirements 9.1, 9.2, 9.3, 9.4, 9.5**

### Property 10: GTFS functionality cohesion
*For any* GTFS-related function, it should be located within the GTFS services directory.
**Validates: Requirements 3.1, 3.2, 3.3, 3.4, 3.5**

## Error Handling

### Centralized Error Handling Strategy

All errors will flow through the centralized error handling middleware:

1. **Application Errors**: Custom error classes (NotFoundError, ValidationError, etc.) with appropriate HTTP status codes
2. **External Service Errors**: Errors from Transport for Ireland API wrapped in ExternalServiceError
3. **Unexpected Errors**: Caught and logged, return 500 status code
4. **Error Logging**: All errors logged with timestamp, message, and stack trace

### Error Flow

```
Route Handler
    ↓ (try/catch)
Controller
    ↓ (throws error)
Service Layer
    ↓ (next(error))
Error Handling Middleware
    ↓
HTTP Response with appropriate status code
```

## Testing Strategy

### Unit Testing

Unit tests will verify individual components in isolation:

1. **Utility Functions**: Test time calculations, formatting, validation
2. **Service Functions**: Test business logic with mocked dependencies
3. **Controller Functions**: Test request handling and response formatting
4. **Configuration**: Test config loading and default application

### Property-Based Testing

Property-based tests will verify the correctness properties defined above using **fast-check**.

**Configuration:**
- Each property test will run a minimum of 100 iterations
- Tests will use custom generators for GTFS data structures
- Each test will be tagged with the property number

**Key Property Tests:**

1. **Route Handler Delegation**: Verify route handlers only contain HTTP logic
2. **Service Independence**: Verify services don't depend on Express objects
3. **Functional Equivalence**: Compare refactored responses with original responses
4. **Error Handling**: Verify all errors are caught by middleware
5. **Configuration Defaults**: Verify defaults are applied correctly

### Integration Testing

Integration tests will verify the complete request flow:

1. **End-to-End API Tests**: Test complete request/response cycle
2. **GTFS Update Integration**: Test update workflow still functions
3. **Error Scenarios**: Test error handling across layers
4. **Backward Compatibility**: Verify existing tests still pass

## Implementation Notes

### Migration Strategy

The refactoring will be performed incrementally:

1. **Phase 1**: Create new directory structure and move utilities
2. **Phase 2**: Extract and refactor GTFS services
3. **Phase 3**: Create routes, controllers, and transit service
4. **Phase 4**: Implement middleware and error handling
5. **Phase 5**: Update application entry point
6. **Phase 6**: Remove old files and update imports

### Backward Compatibility

- Configuration file format remains unchanged
- API endpoints remain unchanged
- All existing tests must pass
- GTFS update mechanism functions identically

### Code Style

- Use JSDoc comments for all public functions
- Use async/await for asynchronous operations
- Use const for immutable values, let for mutable
- Use descriptive variable and function names
- Keep functions small and focused (single responsibility)

### Dependencies

No new dependencies required. All refactoring uses existing packages.

## Deployment Considerations

1. **Testing**: Run full test suite before deployment
2. **Configuration**: Verify config.json is compatible
3. **Monitoring**: Monitor logs for any unexpected errors
4. **Rollback Plan**: Keep old code in git history for quick rollback if needed

## Future Enhancements

After refactoring, the improved structure will enable:

1. **API Versioning**: Easy to add /api/v2 routes
2. **Additional Endpoints**: Clear pattern for adding new endpoints
3. **Caching Layer**: Easy to add caching middleware
4. **Rate Limiting**: Easy to add rate limiting middleware
5. **Database Integration**: Clear data layer for adding database
6. **Microservices**: Services can be extracted to separate processes
