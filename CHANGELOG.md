# Changelog

All notable changes to the NTA API project are documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.0.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [1.0.0] - 2026-12-08

### Official Release

This marks the first stable release of NTA API - a production-grade Node.js Express API for Transport for Ireland's real-time and scheduled transit information.

### Added

#### Core Features
- 🚌 **Real-Time Predictions** - Current arrival predictions via NTA real-time feed with intelligent caching and request throttling
- 📅 **GTFS Schedule Data** - Complete routes, stops, and stop times from Transport for Ireland's GTFS feed
- 🔄 **Automatic Updates** - Scheduled daily updates with zero-downtime deployment strategy
- 🛡️ **Reliability** - Atomic updates with automatic rollback and fallback to scheduled data when real-time unavailable
- 📊 **Comprehensive Logging** - Detailed ISO-8601 formatted logs with automatic rotation and persistent storage
- ⚡ **Efficient Indexing** - SQLite disk-backed index for fast stop time and schedule lookups

#### API Endpoints
- `GET /health` - Health check and system status
- `GET /stops/:stopId` - Retrieve stop information and real-time arrivals
- `GET /stops` - List all available stops with pagination
- `GET /routes` - Retrieve all routes
- `GET /routes/:routeId` - Get specific route details
- `GET /trips/:tripId` - Get trip information
- `GET /schedule/:stopId` - Get scheduled arrivals (GTFS data)

#### Real-Time Features
- Live arrival predictions with time-to-arrival calculations
- Route filtering by ID or short name
- Realtime feed cooldown handling with configurable throttling
- Concurrent request coordination to prevent duplicate data fetches
- Comprehensive arrival diagnostics for troubleshooting

#### Data Management
- Automatic daily GTFS feed updates at configurable times
- Persistent storage of GTFS data with validation
- Disk space management and cleanup of abandoned files
- Atomic transactions ensuring data consistency
- Support for optional service calendar files
- File URL support in download manager for local GTFS sources

#### Reliability & Operations
- Production-ready error handling with detailed logging
- Graceful degradation when real-time data unavailable
- Atomic updates with rollback capabilities
- Automatic cleanup and disk space monitoring
- ISO-8601 normalized logging format
- Rotating file streams for log management

#### Development & Testing
- Comprehensive test suite with 100+ test cases
- Property-based testing with fast-check framework
- Unit tests for all core modules
- Integration tests for real-world scenarios
- Live comparison tests for arrival prediction accuracy
- Jest mock framework for API key testing
- Full ESLint configuration for code quality
- Prettier formatter for consistent code style

#### Documentation
- Complete README with Quick Start guide
- Comprehensive API documentation with examples
- Quick reference guide for common operations
- Code examples in curl, JavaScript, and Python
- Detailed configuration documentation
- Troubleshooting guide with common issues and solutions
- Full API examples with real-world use cases

### Technical Stack

- **Runtime**: Node.js v14.21.1+ (v20+ recommended)
- **Framework**: Express.js v5.1.0
- **Database**: SQLite with better-sqlite3 v9.6.0
- **Scheduling**: node-cron v3.0.3
- **Data Processing**: adm-zip v0.5.10, yauzl v3.2.0
- **Testing**: Jest v30.2.0, fast-check v3.15.0, nock v14.0.10
- **Code Quality**: ESLint v9.39.1, Prettier v3.7.4
- **Utilities**: rotating-file-stream v2.1.6, check-disk-space v3.3.1

### Project Structure

```
├── app.js                 # Express application entry point
├── config/                # Configuration files
├── gtfsData.js           # GTFS data handling and indexing
├── gtfsUpdater.js        # Scheduled GTFS update logic
├── realtimeFeed.js       # Real-time prediction handling
├── downloadManager.js    # HTTP download coordination
├── storageManager.js     # Disk space and file management
├── logger.js             # ISO-8601 logging system
├── csvParser.js          # GTFS CSV parsing utilities
├── fileManager.js        # File operation utilities
├── configLoader.js       # Configuration loading and validation
├── tests/                # Comprehensive test suite
│   ├── unit/            # Unit tests
│   ├── property/        # Property-based tests
│   ├── integration/     # Integration tests
│   └── live/            # Live comparison tests
└── docs/                # Documentation files
```

### Configuration

Fully configurable via environment variables:
- `PORT` - HTTP server port (default: 3000)
- `GTFS_URL` - GTFS feed URL
- `GTFS_UPDATE_HOUR` - Daily update time (UTC, default: 02:00)
- `GTFS_UPDATE_MINUTE` - Update minute (default: 00)
- `REALTIME_FEED_URL` - Real-time prediction feed URL
- `REALTIME_THROTTLE_MS` - Request throttling interval (default: 5000ms)
- `REALTIME_CACHE_TTL_MS` - Cache time-to-live (default: 60000ms)
- `LOG_LEVEL` - Logging level (default: INFO)
- And more - see README for complete list

### Performance Characteristics

- Sub-second response times for cached data
- Automatic request deduplication
- Efficient memory usage with streaming file processing
- SQLite-backed indexing for O(1) stop lookups
- Configurable data retention and cleanup

### Breaking Changes

None - this is the initial stable release.

### Deprecations

None - this is the initial stable release.

### Security

- Input validation on all API endpoints
- Proper error handling without information disclosure
- Secure file handling with temporary directory cleanup
- Support for API key authentication (configurable)

### Known Limitations

- Real-time predictions depend on NTA feed availability
- Some historical trips may not have real-time predictions
- Automatic updates require configured GTFS URL and internet connectivity

### Contributors

- Initial development and stabilization
- Comprehensive test coverage and documentation
- Production deployment preparation

### Installation & Usage

#### Quick Start
```bash
npm install
npm start
curl http://localhost:3000/health
```

#### Full Setup
See README.md for detailed installation and configuration instructions.

#### Testing
```bash
npm test              # Run all tests
npm run test:unit     # Unit tests only
npm run test:integration  # Integration tests
npm run lint          # Code quality check
```

### Support

For issues, questions, or contributions:
1. Check the README.md Troubleshooting section
2. Review documentation in QUICK_REFERENCE.md
3. Check logs in logs/logs.txt for error details
4. See API_EXAMPLES.md for endpoint usage patterns

### Future Roadmap

Potential enhancements for future releases:
- Multi-feed support for other transit agencies
- GraphQL API endpoint
- WebSocket support for real-time updates
- Caching layer optimization
- Performance monitoring dashboards
- Advanced alerting capabilities

---

**Release Type:** Stable  
**Status:** Production Ready  
**Last Updated:** 2026-12-08
