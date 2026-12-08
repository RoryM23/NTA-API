# NTA API - Quick Reference & Examples

This document provides quick-reference examples for all API endpoints.

## Base URL

```
http://localhost:3000
```

---

## 1. Get Trips for a Route

### Request

```bash
curl http://localhost:3000/trips/1
```

### Success Response (HTTP 200)

```json
[
  {
    "trip": {
      "trip_id": "000401R20261208",
      "route_id": "10001",
      "direction_id": 1,
      "start_time": "14:00:00",
      "start_date": "20261208"
    },
    "stop_time_update": [
      {
        "stop_sequence": 1,
        "stop_id": "8220DB000001",
        "arrival": {
          "time": 1733681400,
          "delay": 0
        },
        "departure": {
          "time": 1733681400,
          "delay": 0
        }
      },
      {
        "stop_sequence": 2,
        "stop_id": "8220DB000123",
        "arrival": {
          "time": 1733681800,
          "delay": 120
        },
        "departure": {
          "time": 1733681800,
          "delay": 120
        }
      }
    ]
  }
]
```

### No Trips Found Response (HTTP 202)

```json
{
  "message": "No trips found for route"
}
```

### Not Found Response (HTTP 404)

```json
{
  "message": "Route not found",
  "route": "999"
}
```

### Response Headers

```
X-Realtime-Fetched-At: 2026-12-08T14:25:30.000Z
X-Realtime-Age: 12
X-Realtime-Stale: false
Cache-Control: no-store
```

---

## 2. Get Stop Arrivals

### Request

```bash
curl http://localhost:3000/stops/8220DB000123
```

### Success Response (HTTP 200)

```json
[
  {
    "trip_id": "000401R20261208",
    "stop_id": "8220DB000123",
    "route_id": "10001",
    "route_name": "1",
    "stop_headsign": "Connolly Station",
    "operating_day": "2026-12-08",
    "departure_time": "14:30",
    "mins_to_departure": "5 min",
    "real_time": true
  },
  {
    "trip_id": "000402R20261208",
    "stop_id": "8220DB000123",
    "route_id": "10001",
    "route_name": "1",
    "stop_headsign": "Connolly Station",
    "operating_day": "2026-12-08",
    "departure_time": "14:45",
    "mins_to_departure": "20 min",
    "real_time": true
  },
  {
    "trip_id": "000403S20261208",
    "stop_id": "8220DB000123",
    "route_id": "10001",
    "route_name": "1",
    "stop_headsign": "Connolly Station",
    "operating_day": "2026-12-08",
    "departure_time": "15:00",
    "mins_to_departure": "35 min",
    "real_time": false
  },
  "14:25",
  {
    "stop_name": "Aston Quay"
  }
]
```

### Response Structure

The response is an array where:
- **Indices 0-2**: Up to 3 arrival objects
- **Second-to-last index**: Current time as `HH:MM` string
- **Last index**: Metadata object with `stop_name`

### Arrival Object Fields

| Field | Type | Description |
|-------|------|-------------|
| `trip_id` | string | Unique trip identifier |
| `stop_id` | string | Stop code |
| `route_id` | string | Route identifier |
| `route_name` | string | Route display name (e.g., "1", "14A") |
| `stop_headsign` | string | Destination of the trip |
| `operating_day` | string | ISO date (YYYY-MM-DD) |
| `departure_time` | string | Scheduled/predicted departure time (HH:MM) |
| `mins_to_departure` | string | Time until departure ("5 min", "20 min", "now") |
| `real_time` | boolean | `true` for real-time predictions, `false` for scheduled |

### No Arrivals Response (HTTP 202)

```json
{
  "message": "No realtime arrivals within two hours of the current time",
  "stop_code": "8220DB000123",
  "stop_name": "Aston Quay"
}
```

### Not Found Response (HTTP 404)

```json
{
  "message": "Stop not found",
  "code": "0000DB000000"
}
```

### Response Headers

```
X-Realtime-Fetched-At: 2026-12-08T14:25:30.000Z
X-Realtime-Age: 12
X-Realtime-Stale: false
Cache-Control: no-store
```

### Header Descriptions

| Header | Description |
|--------|-------------|
| `X-Realtime-Fetched-At` | UTC timestamp when NTA feed was last received |
| `X-Realtime-Age` | Seconds elapsed since feed was received |
| `X-Realtime-Stale` | `true` if feed >65s old or last refresh failed; `false` otherwise |
| `Cache-Control` | Always `no-store` to prevent caching |

---

## 3. Health Check

### Request

```bash
curl http://localhost:3000/health
```

### Success Response (HTTP 200)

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

### Response Fields

| Field | Type | Description |
|-------|------|-------------|
| `status` | string | Always `"ok"` if the API is running |
| `gtfs.routes` | number | Total number of transit routes loaded |
| `gtfs.stops` | number | Total number of stops loaded |
| `gtfs.stop_times` | number | Total number of stop-time records loaded |
| `gtfs.trips` | number | Total number of trips loaded |

---

## Common Error Responses

### Real-Time Feed Unavailable (HTTP 503)

```json
{
  "message": "Upstream transit service unavailable",
  "error": "Rate limit exceeded - retry after cooldown"
}
```

**Response Headers:**
```
Retry-After: 300
```

The `Retry-After` header indicates seconds to wait before retrying.

### Service Error (HTTP 502)

```json
{
  "message": "Upstream transit service unavailable",
  "error": "Network connection failed"
}
```

---

## Response Status Codes

| Code | Meaning | Description |
|------|---------|-------------|
| 200 | OK | Successful response with data |
| 202 | Accepted | No data found (but request was valid) |
| 404 | Not Found | Route or stop does not exist |
| 503 | Service Unavailable | Real-time feed unavailable or rate-limited |
| 502 | Bad Gateway | Upstream service error or network issue |

---

## Testing Examples

### Using curl

```bash
# Get trips for route 1
curl -v http://localhost:3000/trips/1

# Get stops at code 8220DB000123
curl -v http://localhost:3000/stops/8220DB000123

# Check API health
curl http://localhost:3000/health
```

### Using JavaScript

```javascript
async function getTrips(route) {
  const response = await fetch(`http://localhost:3000/trips/${route}`);
  const data = await response.json();
  
  console.log('Response Status:', response.status);
  console.log('Realtime Age:', response.headers.get('X-Realtime-Age'));
  console.log('Trips:', data);
  
  return data;
}

async function getStopArrivals(stopCode) {
  const response = await fetch(`http://localhost:3000/stops/${stopCode}`);
  const data = await response.json();
  
  if (response.status === 200) {
    // Extract arrivals (all but last 2 elements)
    const arrivals = data.slice(0, -2);
    const currentTime = data[data.length - 2];
    const stopName = data[data.length - 1];
    
    console.log('Current Time:', currentTime);
    console.log('Stop Name:', stopName.stop_name);
    console.log('Arrivals:', arrivals);
    
    return arrivals;
  } else {
    console.log('Message:', data.message);
    return [];
  }
}

async function checkHealth() {
  const response = await fetch('http://localhost:3000/health');
  const data = await response.json();
  
  console.log('Status:', data.status);
  console.log('Routes:', data.gtfs.routes);
  console.log('Stops:', data.gtfs.stops);
  
  return data;
}

// Usage
getTrips('1');
getStopArrivals('8220DB000123');
checkHealth();
```

### Using Python

```python
import requests
import json

BASE_URL = 'http://localhost:3000'

def get_trips(route):
    response = requests.get(f'{BASE_URL}/trips/{route}')
    print(f'Status: {response.status_code}')
    print(f'Realtime Age: {response.headers.get("X-Realtime-Age")} seconds')
    print(json.dumps(response.json(), indent=2))
    return response.json()

def get_stop_arrivals(stop_code):
    response = requests.get(f'{BASE_URL}/stops/{stop_code}')
    data = response.json()
    
    if response.status_code == 200:
        arrivals = data[:-2]  # All but last 2
        current_time = data[-2]
        stop_name = data[-1]
        
        print(f'Stop: {stop_name["stop_name"]}')
        print(f'Current Time: {current_time}')
        for arrival in arrivals:
            print(f'  Route {arrival["route_name"]} to {arrival["stop_headsign"]} at {arrival["departure_time"]} ({arrival["mins_to_departure"]})')
        
        return arrivals
    else:
        print(f'Message: {data["message"]}')
        return []

def check_health():
    response = requests.get(f'{BASE_URL}/health')
    data = response.json()
    print(f'Status: {data["status"]}')
    print(f'Routes: {data["gtfs"]["routes"]}')
    print(f'Stops: {data["gtfs"]["stops"]}')
    return data

# Usage
get_trips('1')
get_stop_arrivals('8220DB000123')
check_health()
```

---

## Common Use Cases

### 1. Display Next Arrivals at a Stop

```javascript
async function displayNextArrivals(stopCode) {
  const response = await fetch(`http://localhost:3000/stops/${stopCode}`);
  const data = await response.json();
  
  if (response.status === 200) {
    const arrivals = data.slice(0, -2);
    
    arrivals.forEach(arrival => {
      console.log(`${arrival.route_name} to ${arrival.stop_headsign}: ${arrival.departure_time} (${arrival.mins_to_departure})`);
      if (!arrival.real_time) {
        console.log('  ⚠️  Scheduled (real-time unavailable)');
      }
    });
  }
}
```

### 2. Monitor a Route in Real-Time

```javascript
async function monitorRoute(route, intervalSeconds = 10) {
  setInterval(async () => {
    const response = await fetch(`http://localhost:3000/trips/${route}`);
    
    if (response.ok) {
      const trips = await response.json();
      const feedAge = response.headers.get('X-Realtime-Age');
      
      console.clear();
      console.log(`Route ${route} - Feed age: ${feedAge}s`);
      console.log(`Active trips: ${trips.length}`);
    } else {
      console.log('API unavailable');
    }
  }, intervalSeconds * 1000);
}
```

### 3. Check API Health and Restart if Needed

```javascript
async function healthCheck() {
  const response = await fetch('http://localhost:3000/health');
  const data = await response.json();
  
  if (response.ok && data.gtfs.stops > 0) {
    console.log('✅ API is healthy');
    return true;
  } else {
    console.log('❌ API health check failed');
    return false;
  }
}
```

---

## Rate Limiting

The real-time feed is shared across requests and subject to NTA rate limits:

- **Request Spacing**: Upstream requests spaced ≥65 seconds apart
- **Rate Limit**: NTA may return HTTP 429 (Too Many Requests)
- **Retry-After**: Check response header for retry delay
- **Cooldown**: Enforced across process restarts via `temp/realtime-cooldown.json`

If you receive a 503 or 429 response, the `Retry-After` header indicates how many seconds to wait before retrying.
