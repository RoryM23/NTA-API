# NTA API - Quick Reference Card

## 🚀 Quick Start

```bash
npm install
npm start
# API runs on http://localhost:3000
```

## 📍 Endpoints at a Glance

### 1️⃣ Get Trips
```bash
GET /trips/{route}
# Returns: Real-time trip updates for a route
# Example: GET /trips/1
```

### 2️⃣ Get Stop Arrivals
```bash
GET /stops/{stop_code}
# Returns: Up to 3 arrivals within 2 hours
# Example: GET /stops/8220DB000123
```

### 3️⃣ Health Check
```bash
GET /health
# Returns: API status + GTFS record counts
# Example: GET /health
```

---

## 📦 Sample Responses

### Stop Arrival Object
```json
{
  "trip_id": "000401R20261208",
  "route_name": "1",
  "stop_headsign": "Connolly Station",
  "departure_time": "14:30",
  "mins_to_departure": "5 min",
  "real_time": true
}
```

### Health Response
```json
{
  "status": "ok",
  "gtfs": {
    "routes": 150,
    "stops": 3500,
    "stop_times": 45000,
    "trips": 2000
  }
}
```

---

## 🔄 Response Headers

| Header | Example | Meaning |
|--------|---------|---------|
| `X-Realtime-Fetched-At` | `2026-12-08T14:25:30.000Z` | When feed was received |
| `X-Realtime-Age` | `12` | Seconds since receipt |
| `X-Realtime-Stale` | `false` | Feed freshness (>65s=true) |
| `Cache-Control` | `no-store` | Never cache |

---

## 🎯 HTTP Status Codes

| Code | Meaning | Example |
|------|---------|---------|
| **200** | Success with data | Arrivals found |
| **202** | No data found | No trips/arrivals (but valid) |
| **404** | Not found | Route/stop doesn't exist |
| **503** | Unavailable | Real-time feed down or rate-limited |
| **502** | Bad gateway | Upstream service error |

---

## 💻 Quick Code Examples

### curl
```bash
# Get trips for route 1
curl http://localhost:3000/trips/1

# Get arrivals at stop
curl http://localhost:3000/stops/8220DB000123

# Check health
curl http://localhost:3000/health
```

### JavaScript
```javascript
const response = await fetch('http://localhost:3000/stops/8220DB000123');
const data = await response.json();

if (response.status === 200) {
  const arrivals = data.slice(0, -2);
  const currentTime = data[-2];
  const stopName = data[-1];
  
  arrivals.forEach(arr => 
    console.log(`${arr.route_name} at ${arr.departure_time}`)
  );
}
```

### Python
```python
import requests

r = requests.get('http://localhost:3000/stops/8220DB000123')
data = r.json()

if r.status_code == 200:
  arrivals = data[:-2]
  for arr in arrivals:
    print(f"{arr['route_name']} at {arr['departure_time']}")
```

---

## ⚙️ Configuration

**File:** `config/config.json`

```json
{
  "api_key": "your_api_key",
  "gtfs_update": {
    "enabled": true,
    "schedule_interval_hours": 24,
    "retry_attempts": 3,
    "retry_delay_seconds": 300
  }
}
```

**Key Settings:**
- `enabled` - Turn auto-updates on/off
- `schedule_interval_hours` - Update frequency
- `retry_attempts` - How many times to retry failed downloads
- `retry_delay_seconds` - Wait time between retries

---

## 🧪 Testing

```bash
npm test                # All tests
npm run test:unit       # Unit tests
npm run test:property   # Property tests
npm run test:live       # Compare with live TFI site
npm run lint            # Check code
npm run format          # Auto-format
npm run check           # Lint + all tests
```

---

## 🔧 Commands

```bash
npm start              # Start API (port 3000)
npm run start:dev      # Start with auto-reload
npm test               # Run all tests
npm run lint           # Check code style
npm run format         # Auto-format code
```

---

## 📂 Directory Structure

```
nta-api/
├── app.js              # Express server
├── config/config.json  # Configuration
├── config/GTFS/        # GTFS data files
├── logs/logs.txt       # Application logs
├── temp/               # Temporary files
└── tests/              # Test files
```

---

## ⚠️ Common Issues

### "No trips found" or "No arrivals"
- Feed may be stale (check `X-Realtime-Age` header)
- Wait 65+ seconds and retry
- Check if service operates at this time

### 503 Service Unavailable
- Real-time feed rate-limited
- Check `Retry-After` header
- Wait and retry after specified time

### High memory usage
- Normal with large GTFS feeds
- Increase Node.js memory: `node --max-old-space-size=4096 app.js`

### GTFS updates failing
- Check network connectivity
- Verify URL in config.json
- Review `logs/logs.txt` for errors
- Check disk space in `temp/` directory

---

## 📖 More Information

- **Full README:** See `README.md` for complete documentation
- **API Reference:** See `API_EXAMPLES.md` for detailed examples
- **Getting Help:** Check `README.md` Troubleshooting section

---

## 🎓 Stop Arrival Fields

| Field | Type | Description |
|-------|------|-------------|
| `trip_id` | string | Unique trip identifier |
| `stop_id` | string | Stop code |
| `route_id` | string | Route identifier |
| `route_name` | string | Display name ("1", "14A", etc.) |
| `stop_headsign` | string | Destination of trip |
| `operating_day` | string | ISO date (YYYY-MM-DD) |
| `departure_time` | string | HH:MM format |
| `mins_to_departure` | string | "5 min", "20 min", "now" |
| `real_time` | boolean | true=real-time, false=scheduled |

---

## 🌐 Online Resources

**Transport for Ireland:**
- Website: https://www.transportforireland.ie/
- GTFS Data: https://www.transportforireland.ie/transitData/

**Standards:**
- GTFS Spec: https://gtfs.org/
- Real-time: https://gtfs.org/realtime/

---

## 📝 Notes

- Real-time feed shared across requests (rate-limited at 65s intervals)
- Cooldown persisted in `temp/realtime-cooldown.json`
- Up to 3 arrivals returned per stop
- Arrivals within 2-hour window
- Scheduled fallbacks if real-time unavailable
- API continues during GTFS updates (zero-downtime)

---

**Last Updated:** December 2026
**Status:** ✅ Production Ready
