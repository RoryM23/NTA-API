# NTA API Architecture

## System architecture

```mermaid
flowchart LR
    Client["API client / browser"] -->|HTTP| Express["Express API\napp.js"]

    subgraph Application["NTA API process"]
        Express --> Health["GET /health"]
        Express --> Trips["GET /trips/:route"]
        Express --> Stops["GET /stops/:code"]

        Health --> GTFS["GTFS data module\ngtfsData.js"]
        Trips --> GTFS
        Stops --> GTFS
        Stops --> Arrival["Arrival merge and fallback logic"]
        Arrival --> GTFS

        Trips --> RT["Realtime feed cache\nrealtimeFeed.js"]
        Stops --> RT

        Scheduler["GTFS update scheduler\ngtfsUpdater.js"] --> Updater["Update orchestrator"]
        Updater --> Downloader["downloadManager.js"]
        Updater --> Files["fileManager.js"]
        Updater --> GTFS
        Updater --> Storage["storageManager.js"]

        Config["config/config.json\nconfigLoader.js"] --> Express
        Config --> Scheduler
        Config --> Updater

        Logger["logger.js"] --> Logs["logs/"]
    end

    RT -->|x-api-key GET| National["National Transport\nRealtime API"]
    Downloader -->|Download GTFS ZIP| TFI["Transport for Ireland\nStatic GTFS feed"]

    GTFS --> Static["config/GTFS/*.txt"]
    GTFS --> SQLite["Temporary SQLite\nstop-times index"]
    Storage --> Temp["temp/\npart files, caches, backups"]
    Express --> Logger
    Scheduler --> Logger
    Updater --> Logger
```

## Startup flow

```mermaid
flowchart TD
    Start(["Process starts"]) --> Logging["Enable rotating file logging"]
    Logging --> LoadConfig["Load and validate gtfs_update configuration"]
    LoadConfig --> Paths["Resolve GTFS, temp, and backup paths"]
    Paths --> Prepare["Clean abandoned work files\nand check disk space"]
    Prepare --> Validate["Validate existing GTFS files"]

    Validate -->|Valid| UseLocal["Load static GTFS and build/check SQLite index"]
    Validate -->|Invalid| Enabled{"Automatic updates enabled?"}
    Enabled -->|Yes| Download["Run 7-step GTFS update"]
    Enabled -->|No| Fail(["Cannot start"])

    Download --> DownloadOK{"Update succeeded?"}
    DownloadOK -->|Yes| UseLocal
    DownloadOK -->|No| Revalidate["Try existing local GTFS again"]
    Revalidate --> RevalidateOK{"Existing data valid?"}
    RevalidateOK -->|Yes| UseLocal
    RevalidateOK -->|No| Fail

    UseLocal --> Scheduler["Start cron GTFS update scheduler"]
    Scheduler --> Listen["Listen on PORT or port 3000"]
    Listen --> Ready(["API ready"])
```

## GTFS update flow

```mermaid
flowchart TD
    Trigger(["Cron schedule or startup"]) --> Lock{"Update already running?"}
    Lock -->|Yes| Skip(["Skip update"])
    Lock -->|No| Prepare["Check storage and create update workspace"]
    Prepare --> Download["Download GTFS ZIP\nwith exponential retries"]
    Download --> DownloadOK{"Download succeeded?"}
    DownloadOK -->|No| DownloadFail["Record download failure"]
    DownloadOK -->|Yes| Extract["Extract allowed GTFS text files"]
    Extract --> ExtractOK{"Extraction succeeded?"}
    ExtractOK -->|No| Fail
    ExtractOK -->|Yes| Validate["Validate required data and fields"]
    Validate --> ValidateOK{"Valid?"}
    ValidateOK -->|No| Fail
    ValidateOK -->|Yes| Backup["Back up current GTFS data"]
    Backup --> BackupOK{"Backup succeeded?"}
    BackupOK -->|No| Fail
    BackupOK -->|Yes| Replace["Atomically replace files"]
    Replace --> ReplaceOK{"Replacement succeeded?"}
    ReplaceOK -->|No| RollbackReplace["Restore backup"]
    ReplaceOK -->|Yes| Reload["Load files and rebuild stop-times index"]
    Reload --> ReloadOK{"Reload and integrity checks passed?"}
    ReloadOK -->|No| RollbackReload["Restore backup and reload previous data"]
    ReloadOK -->|Yes| CleanupSuccess["Clean update workspace"]

    RollbackReplace --> Fail
    RollbackReload --> Fail
    DownloadFail --> Fail
    CleanupSuccess --> Success(["Update success"])
    Fail["Record failure and clean temporary files"] --> Failed(["Existing GTFS retained or recovery backup preserved"])
```

## API request flows

### Health request

```mermaid
flowchart TD
    Request(["GET /health"]) --> Counts["Read in-memory GTFS record counts"]
    Counts --> Response(["200: status and counts"])
```

### Route trips request

```mermaid
flowchart TD
    Request(["GET /trips/:route"]) --> Lookup["Find route by short name"]
    Lookup --> Found{"Route exists?"}
    Found -->|No| NotFound(["404 Route not found"])
    Found -->|Yes| Feed["Get realtime feed"]
    Feed --> FeedOK{"Feed available?"}
    FeedOK -->|No| Unavailable(["503/502 upstream unavailable"])
    FeedOK -->|Yes| Filter["Filter direction=1 trip updates for route"]
    Filter --> Limit["Limit to 3 trips"]
    Limit --> Trips{"Trips found?"}
    Trips -->|No| Empty(["202 No trips found"])
    Trips -->|Yes| Success(["200 Trip updates"])
```

### Stop arrivals request

```mermaid
flowchart TD
    Request(["GET /stops/:code"]) --> Lookup["Resolve stop code to one or more stops"]
    Lookup --> Found{"Stops found?"}
    Found -->|No| NotFound(["404 Stop not found"])
    Found -->|Yes| Feed["Get realtime feed"]
    Feed --> FeedOK{"Feed available?"}
    FeedOK -->|No| Unavailable(["503/502 upstream unavailable"])
    FeedOK -->|Yes| Realtime["Match realtime trip updates to stop and trip"]
    Realtime --> Classify["Remove canceled, deleted, skipped, and no-data updates"]
    Classify --> Window["Convert real-time times/delays to arrivals in a +/-2-hour window"]
    Window --> Fallback["For missing realtime trips, calculate scheduled arrivals\nusing calendar.txt and calendar_dates.txt"]
    Fallback --> Merge["Deduplicate trip/service-date instances"]
    Merge --> Sort["Sort by departure time and select 3"]
    Sort --> Arrivals{"Arrivals found?"}
    Arrivals -->|No| Empty(["202 No arrivals within two hours"])
    Arrivals -->|Yes| Response(["200 Arrivals plus server time and stop name"])
```

## Realtime feed caching flow

```mermaid
flowchart TD
    Request(["API needs realtime feed"]) --> LoadState["Load persisted cooldown state"]
    LoadState --> StateOK{"Cooldown state valid?"}
    StateOK -->|No| Error(["503 unavailable"])
    StateOK -->|Yes| InFlight{"Refresh already in flight?"}
    InFlight -->|Yes| Wait["Wait for shared refresh"]
    InFlight -->|No| Cooldown{"Minimum interval elapsed?"}
    Cooldown -->|No| CacheCheck["Use existing cache"]
    Cooldown -->|Yes| Refresh["Fetch upstream with API key"]
    Refresh --> HTTP{"HTTP and payload valid?"}
    HTTP -->|429| Retry["Persist Retry-After cooldown"]
    HTTP -->|Other failure| Failed["Mark refresh failed"]
    HTTP -->|Success| Store["Replace in-memory cache\nand reset failure state"]

    Wait --> CacheCheck
    Retry --> CacheCheck
    Failed --> CacheCheck
    Store --> Return(["Return fresh/stale metadata with data"])
    CacheCheck --> Age{"Cache exists and is under 5 minutes old?"}
    Age -->|No| Error
    Age -->|Yes| Return
```

## Deployment and operations view

```mermaid
flowchart LR
    Source["GitHub repository"] --> CI["GitHub Actions CI\nlint and Jest tests"]
    CI --> Release["Release workflow"]
    Release --> Deploy["Deploy workflow"]
    Deploy --> Host["Node.js host"]
    Host --> NGROK["Optional ngrok tunnel"]
    NGROK --> Public["Public API clients"]
    Host --> API["npm start / run.sh"]
    API --> Process["NTA API process"]
    Process --> Disk["config/, temp/, and logs/"]
    Process --> Upstreams["TFI static feed and NTA realtime feed"]
```
