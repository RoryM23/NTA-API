/**
 * GTFS Transit API Server
 * 
 * Express API server that provides real-time transit information by combining:
 * - Static GTFS schedule data (routes, stops, stop_times, trips)
 * - Real-time GTFS data from Transport for Ireland API
 * 
 * Features:
 * - Automatic daily GTFS data updates
 * - Real-time trip information by route
 * - Real-time arrival information by stop
 * - Graceful shutdown handling
 */

const express = require('express');
const app = express();
const { api_key } = require("./config/config.json");
const gtfsData = require('./gtfsData');
const gtfsUpdater = require('./gtfsUpdater');
const configLoader = require('./configLoader');

// ============================================================================
// INITIALIZATION
// ============================================================================

// Load initial GTFS data from files
gtfsData.loadGTFSData();

// Load GTFS update configuration and start automatic update scheduler
const updateConfig = configLoader.loadGTFSUpdateConfig();
gtfsUpdater.startUpdateScheduler(updateConfig);

// Configure Express middleware
app.use(express.json());

// ============================================================================
// SERVER STARTUP
// ============================================================================

const PORT = 3000;
const server = app.listen(PORT, () => {
    let d = Date.now();
    console.log(`${Date(d)}: -I- Server running on port ${PORT}`);
});

// ============================================================================
// GRACEFUL SHUTDOWN HANDLING
// ============================================================================

/**
 * Handle graceful shutdown on SIGTERM or SIGINT signals
 * Ensures:
 * - Update scheduler is stopped
 * - Server connections are closed properly
 * - Process exits cleanly
 * 
 * @param {string} signal - The signal that triggered shutdown (SIGTERM or SIGINT)
 */
function gracefulShutdown(signal) {
    let d = Date.now();
    console.log(`${Date(d)}: -I- ${signal} received, starting graceful shutdown`);
    
    // Stop the automatic update scheduler
    gtfsUpdater.stopUpdateScheduler();
    
    // Close the Express server and wait for existing connections to finish
    server.close(() => {
        d = Date.now();
        console.log(`${Date(d)}: -I- Server closed, exiting process`);
        process.exit(0);
    });
    
    // Force shutdown after 30 seconds if graceful shutdown fails
    setTimeout(() => {
        d = Date.now();
        console.log(`${Date(d)}: -W- Graceful shutdown timeout, forcing exit`);
        process.exit(1);
    }, 30000);
}

// Register shutdown signal handlers
process.on('SIGTERM', () => gracefulShutdown('SIGTERM'));
process.on('SIGINT', () => gracefulShutdown('SIGINT'));

// ============================================================================
// API ENDPOINTS
// ============================================================================

/**
 * GET /trips/:route
 * 
 * Get real-time trip information for a specific route
 * Returns up to 3 upcoming trips with real-time updates
 * 
 * @param {string} route - Route short name (e.g., "46A", "15")
 * @returns {Array} Array of trip objects with real-time information
 */
app.get('/trips/:route', (req, res) => {
    let route = req.params.route.toUpperCase();
    getRouteData(res, route);
});

/**
 * GET /stops/:code
 * 
 * Get real-time arrival information for a specific stop
 * Returns up to 3 upcoming arrivals combining scheduled and real-time data
 * 
 * @param {string} code - Stop code (e.g., "8220DB000123")
 * @returns {Array} Array of arrival objects with real-time information
 */
app.get('/stops/:code', (req, res) => {
    let stop = req.params.code.toUpperCase();
    getStopData(res, stop);
});

// ============================================================================
// ROUTE DATA PROCESSING
// ============================================================================

/**
 * Extract relevant trip updates for a specific route from real-time GTFS data
 * Filters trips by route_id and direction, returning up to 3 trips
 * 
 * @param {object} Data - Real-time GTFS data from Transport for Ireland API
 * @param {object} routeInfo - Route information object with route_id, route_short_name, route_long_name
 * @returns {Promise<Array>} Array of up to 3 trip update objects
 */
async function useRouteData(Data, routeInfo) {
    let d = Date.now();
    const trips = Data.entity;
    let temp_trips = [];
    let num_trips = 0;

    console.log(`${Date(d)}: -I- searching for trip with route_id: ${routeInfo.route_id}`);
    
    // Filter trips by route_id and direction (direction_id == 1)
    for (let index = 0; index < trips.length; index++) {
        let trip = trips[index].trip_update;
        
        // Match route and direction, limit to 3 trips
        if (trip.trip.route_id == routeInfo.route_id && 
            trip.trip.direction_id == 1 && 
            num_trips < 3) {
            temp_trips.push(trip);
            num_trips += 1;
            console.log(`${Date(d)}: -I- got gtfs data for ${routeInfo.route_short_name} => ${routeInfo.route_long_name}`);
        }
    }

    return temp_trips;
}

/**
 * Fetch and return real-time trip data for a specific route
 * Combines static GTFS route information with real-time trip updates
 * 
 * @param {object} res - Express response object
 * @param {string} route - Route short name (e.g., "46A")
 * @returns {Promise<object>} JSON response with trip data or error
 */
async function getRouteData(res, route) {
    let d = Date.now();
    let Data;
    
    // Look up route information from static GTFS data
    const routeInfo = await getRouteID(route);
    
    try {
        // Fetch real-time GTFS data from Transport for Ireland API
        const response = await fetch("https://api.nationaltransport.ie/gtfsr/v2/gtfsr?format=json", {
            method: "GET",
            headers: {
                "x-api-key": api_key
            }
        })
            .then(response => response.json())
            .then(data => Data = data);
        
        // Extract relevant trips for this route
        let trips = await useRouteData(Data, routeInfo);
        
        // Return appropriate response based on whether trips were found
        if (trips.length == 0) {
            console.log(`${Date(d)}: -W- No trips found for route`);
            return res.status(202).json({ message: 'No trips found for route' });
        } else {
            console.log(`${Date(d)}: -I- sent trip data`);
            return res.status(200).json(trips);
        }
    } catch (error) {
        console.error(`${Date(d)}: -E- Error:`, error);
        return res.status(404).json({ message: 'Task not found', error: error });
    }
}

/**
 * Look up full route information by route short name
 * Searches static GTFS routes data for matching route
 * 
 * @param {string} route - Route short name (e.g., "46A")
 * @returns {Promise<object>} Route object with full details (route_id, route_short_name, route_long_name, etc.)
 */
async function getRouteID(route) {
    let d = Date.now();
    const routes = gtfsData.getRoutes();
    
    // Search for matching route by short name
    for (let index = 0; index < routes.length; index++) {
        let currentRoute = routes[index];
        if (currentRoute.route_short_name == route) {
            route = currentRoute;
            console.log(`${Date(d)}: -I- got route info: ${route}`);
        }
    }
    
    return route;
}

/**
 * Look up full stop information by stop code
 * Searches static GTFS stops data for matching stop
 * 
 * @param {string} stop - Stop code (e.g., "8220DB000123")
 * @returns {Promise<object>} Stop object with full details (stop_id, stop_name, stop_code, etc.)
 */
async function getStopID(stop) {
    let d = Date.now();
    const stops = gtfsData.getStops();
    
    // Search for matching stop by stop code
    for (let index = 0; index < stops.length; index++) {
        let currentStop = stops[index];
        if (currentStop.stop_code == stop) {
            stop = currentStop;
            console.log(`${Date(d)}: -I- got stop info: ${stop}`);
        }
    }
    
    return stop;
}

// ============================================================================
// STOP DATA PROCESSING
// ============================================================================

/**
 * Fetch and return real-time arrival data for a specific stop
 * Combines scheduled stop times with real-time updates to provide accurate arrival predictions
 * 
 * @param {object} res - Express response object
 * @param {string} stop - Stop code (e.g., "8220DB000123")
 * @returns {Promise<object>} JSON response with arrival data or error
 */
async function getStopData(res, stop) {
    let d = Date.now();
    let Data;
    let lastUpdate;
    
    // Look up stop information from static GTFS data
    const stopInfo = await getStopID(stop);
    
    // Get planned departures for the next 2 hours from static GTFS data
    const plannedTimes = await findCurrentTrips(stopInfo);
    
    try {
        // Fetch real-time GTFS data from Transport for Ireland API
        const response = await fetch("https://api.nationaltransport.ie/gtfsr/v2/gtfsr?format=json", {
            method: "GET",
            headers: {
                "x-api-key": api_key
            }
        })
            .then(response => response.json())
            .then(data => Data = data);
        
        // Merge real-time updates with planned times
        let trips = await useStopData(Data, stopInfo, plannedTimes);
        
        // Handle case where no real-time updates are available
        if (trips.length == 0) {
            console.log(`${Date(d)}: -W- No new trip updates found for stop`);
            return res.status(202).json(lastUpdate);
        } else {
            lastUpdate = trips;
            console.log(`${Date(d)}: -I- sent trip data`);
            
            // Add current time to response for client reference
            let now = new Date(Date.now());
            let hours = now.getHours();
            hours = hours < 10 ? `0${hours}` : `${hours}`;
            
            let mins = now.getMinutes();
            mins = mins < 10 ? `0${mins}` : `${mins}`;
            
            let time = `${hours}:${mins}`;
            trips.push(time);
            
            return res.status(200).json(trips);
        }
    } catch (error) {
        console.error(`${Date(d)}: -E- Error:`, error);
        return res.status(404).json({ message: 'Task not found', error: error });
    }
}

/**
 * Merge real-time trip updates with planned stop times
 * Prioritizes real-time data when available, falls back to scheduled times
 * Returns up to 3 upcoming arrivals
 * 
 * @param {object} Data - Real-time GTFS data from Transport for Ireland API
 * @param {object} stopInfo - Stop information object
 * @param {object} plannedTimes - Planned departure times from static GTFS data
 * @returns {Promise<Array>} Array of up to 3 trip objects with real-time or scheduled information
 */
async function useStopData(Data, stopInfo, plannedTimes) {
    let d = Date.now();
    const trips = Data.entity;
    let temp_trips = [];
    let num_trips = 0;

    console.log(`${Date(d)}: -I- searching for real time trip with stop_id: ${stopInfo.stop_id}`);
    
    // Match real-time updates with planned trips
    for (let index = 0; index < plannedTimes.trips.length; index++) {
        let plannedTrip = plannedTimes.trips[index];

        // Search for matching trip in real-time data
        for (let i = 0; i < trips.length; i++) {
            let trip = trips[i].trip_update;

            // Found matching trip - mark as having real-time data
            if (trip.trip.trip_id == plannedTrip.trip_id) {
                plannedTimes.trips[index].real_time = true;

                // Process stop time updates for this trip
                if (trip.stop_time_update != undefined || trip.stop_time_update != null) {
                    for (let j = 0; j < trip.stop_time_update.length; j++) {
                        // Find update for our specific stop (skip if trip is cancelled at this stop)
                        if (trip.stop_time_update[j].stop_id == stopInfo.stop_id && 
                            trip.stop_time_update[j].schedule_relationship != `SKIPPED`) {
                            console.log(`${Date(d)}: -I- got gtfs data for route ${plannedTimes.trips[index].route_name} at stop ${stopInfo.stop_name}`);

                            // Apply delay information if available
                            if (trip.stop_time_update[j].departure != null || 
                                trip.stop_time_update[j].departure != undefined) {
                                console.log(`${Date(d)}: -I- calculating delay to planned time`);
                                plannedTimes = await addDelay(plannedTimes, trip, index, i, j);
                            }
                        }
                    }
                }
            }
        }
    }

    // Calculate minutes until departure for all trips
    plannedTimes = await getMinsToDeparture(plannedTimes);
    
    // Sort trips by departure time (earliest first)
    plannedTimes = await sortTripsByDeparture(plannedTimes);
    
    // Select up to 3 trips, prioritizing real-time data
    // Phase 1: Add real-time trips
    for (let index = 0; index < plannedTimes.trips.length; index++) {
        let trip = plannedTimes.trips[index];
        
        // Only include future departures with real-time data
        if (num_trips < 3 && 
            plannedTimes.trips[index].real_time == true && 
            plannedTimes.trips[index].mins_to_departure >= 0) {
            
            // Handle insertion to maintain sorted order
            if (temp_trips.length > 0) {
                if (trip.mins_to_departure < temp_trips[num_trips - 1].mins_to_departure && 
                    temp_trips.length < 3) {
                    temp_trips[num_trips - 1] = trip;
                } else {
                    temp_trips.push(trip);
                    num_trips += 1;
                    console.log(`${Date(d)}: -I- add real time arrival ${num_trips}/3 to list`);
                }
            } else {
                temp_trips.push(trip);
                num_trips += 1;
                console.log(`${Date(d)}: -I- add real time arrival ${num_trips}/3 to list`);
            }
        }
    }
    
    // Phase 2: Fill remaining slots with planned times if needed
    if (temp_trips.length < 3 && temp_trips.length > 0) {
        // Add planned times that are after the last real-time trip
        for (let index = 0; index < plannedTimes.trips.length; index++) {
            let trip = plannedTimes.trips[index];
            if (temp_trips.length < 3 && 
                trip.mins_to_departure > temp_trips[num_trips - 1].mins_to_departure && 
                plannedTimes.trips[index].real_time == false && 
                plannedTimes.trips[index].mins_to_departure >= 0) {
                temp_trips.push(trip);
                num_trips += 1;
                console.log(`${Date(d)}: -I- add planned time arrival ${num_trips}/3 to list`);
            }
        }
    } else {
        // No real-time data available, use planned times only
        for (let index = 0; index < plannedTimes.trips.length; index++) {
            let trip = plannedTimes.trips[index];
            if (temp_trips.length < 3 && 
                plannedTimes.trips[index].real_time == false && 
                plannedTimes.trips[index].mins_to_departure >= 0) {
                temp_trips.push(trip);
                num_trips += 1;
                console.log(`${Date(d)}: -I- add planned time arrival ${num_trips}/3 to list`);
            }
        }
    }

    // Format minutes to departure as user-friendly strings
    temp_trips = await setMinsString(temp_trips);
    
    return temp_trips;
}

// ============================================================================
// PLANNED TRIP PROCESSING
// ============================================================================

/**
 * Find all planned trips for a stop within the next 2 hours
 * Searches static GTFS stop_times data and enriches with route and trip information
 * 
 * @param {object} stopInfo - Stop information object
 * @returns {Promise<object>} Object containing array of planned trips with full details
 */
async function findCurrentTrips(stopInfo) {
    let d = Date.now();

    // Calculate time window (now + 2 hours)
    let now = new Date(Date.now());
    now.setHours(now.getHours() - parseInt(1));
    let targetTime = new Date();
    targetTime.setHours(now.getHours() + parseInt(2));
    
    // Format date components with zero-padding
    let day;
    if (targetTime.getDate() + 1 < 10) {
        day = `0${targetTime.getDate()}`;
    } else {
        day = `${targetTime.getDate()}`;
    }
    
    let currentDay;
    if (now.getDate() + 1 < 10) {
        currentDay = `0${now.getDate()}`;
    } else {
        currentDay = `${now.getDate()}`;
    }
    
    let month;
    if (targetTime.getMonth() + 1 < 10) {
        month = `0${targetTime.getMonth() + 1}`;
    } else {
        month = `${targetTime.getMonth() + 1}`;
    }
    
    let year = targetTime.getFullYear();
    let time;

    let temp_trips = [];
    let temp_trips_filtered = [];
    let finalPlannedData = { trips: [] };

    console.log(`${Date(d)}: -I- searching planned stop departures with next 2 hours, from: ${now} until: ${targetTime}`);
    
    // Search stop_times for departures at this stop within time window
    const stop_times = gtfsData.getStopTimes();
    temp_trips = await getPlannedDepartures(stop_times, temp_trips, stopInfo, targetTime, time, year, month, currentDay, now);

    // Build structured trip objects
    console.log(`${Date(d)}: -I- refining found trips`);
    for (let index = 0; index < temp_trips.length; index++) {
        let stop = temp_trips[index];
        temp_trips_filtered.push(stop);
        finalPlannedData.trips.push({
            "trip_id": `${stop.trip_id}`,
            "stop_id": `${stop.stop_id}`,
            "route_id": `tbd`,
            "route_name": `tbd`,
            "operating_day": `tbd`,
            "departure_time": `${stop.departure_time}`,
            "mins_to_departure": `tbd`,
            "stop_headsign": `${stop.stop_headsign}`,
            "real_time": false,
        });
    }

    // Enrich trip data with additional information
    finalPlannedData = await setOperatingDay(finalPlannedData, stopInfo, targetTime, time, year, month, currentDay, now);
    finalPlannedData = await getStopHeadsign(finalPlannedData);
    finalPlannedData = await getStopRoute(finalPlannedData);
    finalPlannedData = await getMinsToDeparture(finalPlannedData);
    finalPlannedData = await sortTripsByDeparture(finalPlannedData);
    
    console.log(`${Date(d)}: -I- final trip list complied`);
    return finalPlannedData;
}

/**
 * Sort trips by departure time (earliest first)
 * 
 * @param {object} finalPlannedData - Object containing trips array
 * @returns {Promise<object>} Same object with trips sorted by mins_to_departure
 */
async function sortTripsByDeparture(finalPlannedData) {
    let d = Date.now();
    console.log(`${Date(d)}: -I- Sorted trips by departure time`);
    
    // Sort by minutes to departure (ascending)
    finalPlannedData.trips.sort((a, b) => parseFloat(a.mins_to_departure) - parseFloat(b.mins_to_departure));
    
    return finalPlannedData;
}

/**
 * Enrich trip data with headsign (destination) information from trips.txt
 * Also populates route_id for each trip
 * 
 * @param {object} finalPlannedData - Object containing trips array
 * @returns {Promise<object>} Same object with headsign and route_id populated
 */
async function getStopHeadsign(finalPlannedData) {
    let d = Date.now();
    const planned_trips = gtfsData.getTrips();
    console.log(`${Date(d)}: -I- Setting Destinations for trips`);
    
    // Match each trip with its headsign from trips.txt
    for (let index = 0; index < finalPlannedData.trips.length; index++) {
        let tripId = finalPlannedData.trips[index].trip_id;
        
        for (let i = 0; i < planned_trips.length; i++) {
            if (tripId == planned_trips[i].trip_id) {
                finalPlannedData.trips[index].stop_headsign = planned_trips[i].trip_headsign;
                finalPlannedData.trips[index].route_id = planned_trips[i].route_id;
            }
        }
    }
    
    return finalPlannedData;
}

/**
 * Enrich trip data with route names from routes.txt
 * 
 * @param {object} finalPlannedData - Object containing trips array with route_id populated
 * @returns {Promise<object>} Same object with route_name populated
 */
async function getStopRoute(finalPlannedData) {
    let d = Date.now();
    const routes = gtfsData.getRoutes();
    console.log(`${Date(d)}: -I- Setting route names for trips`);
    
    // Match each trip's route_id with route short name
    for (let index = 0; index < finalPlannedData.trips.length; index++) {
        let stop = finalPlannedData.trips[index];
        
        for (let i = 0; i < routes.length; i++) {
            if (stop.route_id == routes[i].route_id) {
                finalPlannedData.trips[index].route_name = routes[i].route_short_name;
            }
        }
    }
    
    return finalPlannedData;
}

/**
 * Extract planned departures for a specific stop within a time window
 * Handles GTFS times that extend past midnight (e.g., 25:30:00)
 * 
 * @param {Array} stop_times - Array of all stop_times from GTFS data
 * @param {Array} temp_trips - Accumulator array for matching trips
 * @param {object} stopInfo - Stop information object
 * @param {Date} targetTime - End of time window
 * @param {Date} time - Working variable for time calculations
 * @param {string} year - Year string
 * @param {string} month - Month string (zero-padded)
 * @param {string} currentDay - Day string (zero-padded)
 * @param {Date} now - Current time
 * @returns {Promise<Array>} Array of stop_time objects within the time window
 */
async function getPlannedDepartures(stop_times, temp_trips, stopInfo, targetTime, time, year, month, currentDay, now) {
    let d = Date.now();
    let tempTrips = [];
    tempTrips = temp_trips;
    
    // Search all stop_times for matches at this stop
    for (let index = 0; index < stop_times.length; index++) {
        let stop = stop_times[index];
        
        // Filter by stop_id and pickup_type (0 = regular pickup)
        if (stop.stop_id == stopInfo.stop_id && stop.pickup_type == 0) {
            // Handle GTFS times that extend past midnight (e.g., 25:30:00 = 1:30 AM next day)
            if (parseInt(stop.departure_time.substr(0, 2)) >= 24) {
                time = `${year}-${month}-${currentDay + 1}T${parseInt(stop.departure_time.substr(0, 2)) - 24}${stop.departure_time.substr(2, 5)}`;
                time = new Date(time);
            } else {
                time = `${year}-${month}-${currentDay}T${stop.departure_time.substr(0, 5)}`;
                time = new Date(time);
            }
            
            // Include if within time window (now to now+2hours)
            if (time < targetTime && time >= now) {
                tempTrips.push(stop);
                console.log(`${Date(d)}: -I- found stop departure with next 2 hours, on trip ${stop.trip_id}`);
            }
        }
    }
    
    return tempTrips;
}

/**
 * Set operating day for each trip and normalize times that extend past midnight
 * GTFS allows times like 25:30:00 to represent 1:30 AM the next day
 * 
 * @param {object} finalPlannedData - Object containing trips array
 * @param {object} stopInfo - Stop information object (unused but kept for consistency)
 * @param {Date} targetTime - Target time (unused but kept for consistency)
 * @param {Date} time - Working variable (unused but kept for consistency)
 * @param {string} year - Year string
 * @param {string} month - Month string (zero-padded)
 * @param {string} currentDay - Day string (zero-padded)
 * @param {Date} now - Current time (unused but kept for consistency)
 * @returns {Promise<object>} Same object with operating_day set and times normalized
 */
async function setOperatingDay(finalPlannedData, stopInfo, targetTime, time, year, month, currentDay, now) {
    let d = Date.now();
    console.log(`${Date(d)}: -I- setting operating days and correcting time after midnight`);
    
    for (let index = 0; index < finalPlannedData.trips.length; index++) {
        // Normal time (before midnight)
        if (parseInt(finalPlannedData.trips[index].departure_time.substr(0, 2)) < 24) {
            finalPlannedData.trips[index].operating_day = `${year}-${month}-${currentDay}`;
            finalPlannedData.trips[index].departure_time = `${finalPlannedData.trips[index].departure_time.substr(0, 5)}`;
        } else {
            // Time extends past midnight (e.g., 25:30:00)
            finalPlannedData.trips[index].operating_day = `${year}-${month}-${currentDay + 1}`;
            
            // Normalize hour to 0-23 range
            if (parseInt(finalPlannedData.trips[index].departure_time.substr(0, 2)) >= 24) {
                finalPlannedData.trips[index].departure_time = `${parseInt(finalPlannedData.trips[index].departure_time.substr(0, 2)) - 24}${finalPlannedData.trips[index].departure_time.substr(2, 3)}`;
            }
        }
    }
    
    console.log(`${Date(d)}: -I- Finished setting operating day`);
    return finalPlannedData;
}

/**
 * Calculate minutes until departure for each trip
 * 
 * @param {object} finalPlannedData - Object containing trips array with operating_day and departure_time
 * @returns {Promise<object>} Same object with mins_to_departure calculated
 */
async function getMinsToDeparture(finalPlannedData) {
    let d = Date.now();
    let time;
    const now = new Date(Date.now());
    console.log(`${Date(d)}: -I- setting mins until departure`);
    
    for (let index = 0; index < finalPlannedData.trips.length; index++) {
        // Construct full datetime from operating_day and departure_time
        time = `${finalPlannedData.trips[index].operating_day}T${finalPlannedData.trips[index].departure_time}`;
        time = new Date(time);
        
        // Calculate difference in minutes
        let mins = Math.floor((time - now) / 60000);
        
        finalPlannedData.trips[index].mins_to_departure = mins;
    }
    
    console.log(`${Date(d)}: -I- Finished setting mins until departure`);
    return finalPlannedData;
}

// ============================================================================
// TIME CALCULATION HELPERS
// ============================================================================

/**
 * Apply real-time delay information to a planned departure time
 * Handles minute and hour overflow, including day rollover
 * 
 * @param {object} plannedTimes - Object containing trips array
 * @param {object} trip - Real-time trip update object
 * @param {number} index - Index of trip in plannedTimes.trips array
 * @param {number} i - Index in real-time trips array (unused but kept for consistency)
 * @param {number} j - Index of stop_time_update in trip
 * @returns {Promise<object>} Updated plannedTimes object with delay applied
 */
async function addDelay(plannedTimes, trip, index, i, j) {
    // Only process positive delays
    if (parseInt((trip.stop_time_update[j].departure.delay)) > 0) {
        // Add delay (in minutes) to scheduled departure time
        let newTime = parseInt(plannedTimes.trips[index].departure_time.substr(3, 2)) + 
                      parseInt((trip.stop_time_update[j].departure.delay));
        
        // Handle minute overflow (>60 minutes)
        if (newTime > 60) {
            // Calculate new minutes (remainder after hour overflow)
            let newMins = 60 * ((newTime % 60) / 100);
            newMins = Math.floor(newMins) < 10 ? `0${Math.floor(newMins)}` : `${Math.floor(newMins)}`;
            
            // Calculate new hours (add overflow hours)
            let newHours = parseInt(plannedTimes.trips[index].departure_time.substr(0, 2)) + 
                          Math.floor(newTime / 60);
            
            // Handle day rollover (hour >= 24)
            if (newHours >= 24) {
                plannedTimes.trips[index].departure_time = `0${newHours - 24}:${newMins}`;
                // Increment day in operating_day
                plannedTimes.trips[index].operating_day = 
                    `${plannedTimes.trips[index].operating_day.substr(0, 9)}${parseInt(plannedTimes.trips[index].operating_day.substr(8, 1)) + 1}`;
            } else {
                plannedTimes.trips[index].departure_time = `${newHours}:${newMins}`;
            }
        } else {
            // No hour overflow, just update minutes
            newTime = Math.floor(newTime) < 10 ? `0${Math.floor(newTime)}` : `${Math.floor(newTime)}`;
            plannedTimes.trips[index].departure_time = 
                `${parseInt(plannedTimes.trips[index].departure_time.substr(0, 2))}:${Math.floor(newTime)}`;
        }
    }
    
    return plannedTimes;
}

/**
 * Format minutes to departure as user-friendly strings
 * Converts numeric minutes to "now" or "X min" format
 * 
 * @param {Array} plannedTimes - Array of trip objects
 * @returns {Promise<Array>} Same array with mins_to_departure formatted as strings
 */
async function setMinsString(plannedTimes) {
    let d = Date.now();
    console.log(`${Date(d)}: -I- setting mins as string`);
    
    for (let index = 0; index < plannedTimes.length; index++) {
        if (plannedTimes[index].mins_to_departure == 0) {
            plannedTimes[index].mins_to_departure = "now";
        } else {
            plannedTimes[index].mins_to_departure = `${plannedTimes[index].mins_to_departure} min`;
        }
    }
    
    return plannedTimes;
}