const express = require('express');
const app = express();
const { api_key } = require("./config/config.json");
const { routes } = require("./config/GTFS/routes.json");
const { stop_times } = require("./config/GTFS/stop_times.json");
const { stops } = require("./config/GTFS/stops.json");
const { planned_trips } = require("./config/GTFS/trips.json");

// Middleware to handle JSON requests
app.use(express.json());

const PORT = 3000;
app.listen(PORT, () => {
    let d = Date.now();
    console.log(`${Date(d)}: -I- Server running on port ${PORT}`);
});

// Endpoint: /tasks
// HTTP Method: get
// Description: get all tasks..
// Request:

app.get('/trips/:route', (req, res) => {
    let route = req.params.route.toUpperCase();
    getRouteData(res, route);
});

app.get('/stops/:code', (req, res) => {
    let stop = req.params.code.toUpperCase();
    getStopData(res, stop);
});

async function useRouteData(Data, routeInfo) {
    let d = Date.now();
    const trips = Data.entity;
    let temp_trips = [];
    let num_trips = 0;

    console.log(`${Date(d)}: -I- searching for trip with route_id: ${routeInfo.route_id}`);
    for (let index = 0; index < trips.length; index++) {
        let trip = trips[index].trip_update;
        if (trip.trip.route_id == routeInfo.route_id && trip.trip.direction_id == 1 && num_trips < 3) {
            temp_trips.push(trip);
            num_trips += 1;
            console.log(`${Date(d)}: -I- got gtfs data for ${routeInfo.route_short_name} => ${routeInfo.route_long_name}`);
        }
    }

    return temp_trips;
}

async function getRouteData(res, route) {
    let d = Date.now();
    let Data;
    const routeInfo = await getRouteID(route);
    try {
        const response = await fetch("https://api.nationaltransport.ie/gtfsr/v2/gtfsr?format=json", {
            method: "GET",
            headers: {
                "x-api-key": api_key
            }
        })
            .then(response => response.json())
            .then(data => Data = data);
        let trips = await useRouteData(Data, routeInfo);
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

async function getRouteID(route) {
    let d = Date.now();
    for (let index = 0; index < routes.length; index++) {
        let currentRoute = routes[index];
        if (currentRoute.route_short_name == route) {
            route = currentRoute;
            console.log(`${Date(d)}: -I- got route info: ${route}`);
        }
    }
    return route;
}

async function getStopID(stop) {
    let d = Date.now();
    for (let index = 0; index < stops.length; index++) {
        let currentStop = stops[index];
        if (currentStop.stop_code == stop) {
            stop = currentStop;
            console.log(`${Date(d)}: -I- got stop info: ${stop}`);
        }
    }
    return stop;
}

let lastUpdate;
async function getStopData(res, stop) {
    let d = Date.now();
    let Data;
    const stopInfo = await getStopID(stop);
    const plannedTimes = await findCurrentTrips(stopInfo);
    try {
        const response = await fetch("https://api.nationaltransport.ie/gtfsr/v2/gtfsr?format=json", {
            method: "GET",
            headers: {
                "x-api-key": api_key
            }
        })
            .then(response => response.json())
            .then(data => Data = data);
        let trips = await useStopData(Data, stopInfo, plannedTimes);
        if (trips.length == 0) {
            console.log(`${Date(d)}: -W- No new trip updates found for stop`);
            return res.status(202).json(lastUpdate);
        } else {
            // write logic to check last update
            lastUpdate = trips;
            console.log(`${Date(d)}: -I- sent trip data`);
            return res.status(200).json(trips);
        }
    } catch (error) {
        console.error(`${Date(d)}: -E- Error:`, error);
        return res.status(404).json({ message: 'Task not found', error: error });
    }
}

async function useStopData(Data, stopInfo, plannedTimes) {
    let d = Date.now();
    const trips = Data.entity;
    let temp_trips = [];
    let num_trips = 0;

    console.log(`${Date(d)}: -I- searching for real time trip with stop_id: ${stopInfo.stop_id}`);
    for (let index = 0; index < plannedTimes.trips.length; index++) {
        let plannedTrip = plannedTimes.trips[index];
        for (let index = 0; index < trips.length; index++) {
            let trip = trips[index].trip_update;
            if (trip.trip.trip_id == plannedTrip) {
                console.log(`${Date(d)}: -I- got gtfs data for trip ${plannedTrip}`);
                plannedTimes[`${trip.trip.trip_id}`].real_time = true;
                for (let index = 0; index < trip.stop_time_update.length; index++) {
                    if (trip.stop_time_update[index].stop_id == stopInfo.stop_id) {
                        console.log(`${Date(d)}: -I- got gtfs data for stop ${stopInfo.stop_name}`);
                        console.log(trip.stop_time_update[index]);
                        if (trip.stop_time_update[index].departure.delay != null) {
                            let newTime = parseInt(plannedTimes[`${trip.trip.trip_id}`].departure_time.substr(3, 2)) + parseInt((trip.stop_time_update[index].departure.delay));
                            plannedTimes[`${trip.trip.trip_id}`].departure_time = `${plannedTimes[`${trip.trip.trip_id}`].departure_time.substr(0, 2)}:${newTime}:00`;
                        }
                    }
                }
            }
        }
    }
    for (let index = 0; index < plannedTimes.trips.length; index++) {
        let tripId = plannedTimes.trips[index];
        let trip = plannedTimes[`${tripId}`];
        if (num_trips < 3 && plannedTimes[`${tripId}`].real_time == true) {
            temp_trips.push(trip);
            num_trips += 1;
            console.log(`${Date(d)}: -I- add arrival ${num_trips}/3 to list`);
        }
    }

    if (temp_trips.length < 3) {
        for (let index = 0; index < plannedTimes.trips.length; index++) {
            let tripId = plannedTimes.trips[index];
            let trip = plannedTimes[`${tripId}`];
            if (temp_trips.length < 3) {
                temp_trips.push(trip);
                num_trips += 1;
                console.log(`${Date(d)}: -I- add arrival ${num_trips}/3 to list`);
            }
        }
    }

    console.log(plannedTimes);

    return temp_trips;
}

async function findCurrentTrips(stopInfo) {
    let d = Date.now();

    const now = new Date(Date.now());
    let targetTime = new Date();
    targetTime.setHours(now.getHours() + parseInt(2));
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
    let temp_stop_sequnce = [];
    let finalPlannedData = { trips: [] };

    console.log(`${Date(d)}: -I- searching planned stop departures with next 2 hours, from: ${now} until: ${targetTime}`);
    for (let index = 0; index < stop_times.length; index++) {
        let stop = stop_times[index];
        if (stop.stop_id == stopInfo.stop_id) {
            time = `${year}-${month}-${currentDay}T${stop.departure_time.substr(0, 5)}`;
            time = new Date(time);
            if (time < targetTime && time >= now) {
                temp_stop_sequnce.push(stop.stop_sequence);
                temp_trips.push(stop);
                console.log(`${Date(d)}: -I- found stop departure with next 2 hours, on trip ${stop.trip_id}`);
            }
        }
    }

    console.log(`${Date(d)}: -I- refining found trips`);
    let lowest_sequence;
    for (let index = 0; index < temp_trips.length; index++) {
        let stop = temp_trips[index];
        lowest_sequence = await getLowest(temp_stop_sequnce);
    }
    console.log(`${Date(d)}: -I- lowest stop sequence for stop found: ${lowest_sequence}`);
    for (let index = 0; index < temp_trips.length; index++) {
        let stop = temp_trips[index];
        if (stop.stop_sequence == lowest_sequence) {
            console.log(`${Date(d)}: -I- added trip to refined list ${stop.trip_id}`);
            temp_trips_filtered.push(stop);
            finalPlannedData.trips.push(stop.trip_id);
            finalPlannedData[`${stop.trip_id}`] = {
                "trip_id": `${stop.trip_id}`,
                "stop_id": `${stop.stop_id}`,
                "departure_time": `${stop.departure_time}`,
                "stop_headsign": `${stop.stop_headsign}`,
                "real_time": false,
            };
        }
    }
    finalPlannedData = await sortTripsByDeparture(finalPlannedData, year, month, currentDay);
    console.log(`${Date(d)}: -I- trips sorted by planned times: ${lowest_sequence}`);
    return finalPlannedData;
}

async function getLowest(arr) {
    let val;
    for (let index = 0; index < arr.length; index++) {
        if (index == 0) {
            val = arr[index];
        }
        if (val > arr[index]) {
            val = arr[index];
        }
    }
    return val;
}

async function sortTripsByDeparture(finalPlannedData, year, month, day) {
    let d = Date.now();
    let previousTime;
    let currentTime;
    let highestTimeTrip = await getHighestTime(finalPlannedData, year, month, day);
    console.log(`${Date(d)}: -I- Latest trip: ` + highestTimeTrip);
    let lowestTimeTrip = await getLowestTime(finalPlannedData, year, month, day);
    console.log(`${Date(d)}: -I- Soonest trip: ` + lowestTimeTrip);

    let latestSorted = false;
    let soonestSorted = false;
    let bothSorted = false;
    let loopNum = 0;
    console.log(`${Date(d)}: -I- Starting trip sorting`);
    while (bothSorted == false) {
        for (let index = 0; index < finalPlannedData.trips.length; index++) {
            currentTime = `${year}-${month}-${day}T${finalPlannedData[`${finalPlannedData.trips[index]}`].departure_time.substr(0, 5)}`;
            currentTime = new Date(currentTime);
            if (currentTime < previousTime && index != 0) {
                finalPlannedData.trips = await shift(finalPlannedData.trips, index, index - 1);
            }
            previousTime = currentTime;
        }
        if (highestTimeTrip == finalPlannedData.trips[finalPlannedData.trips.length] && latestSorted == false) {
            latestSorted = true;
            console.log(`${Date(d)}: -I- Sorted latest trip`);
        } else if (highestTimeTrip == finalPlannedData.trips[finalPlannedData.trips.length - 1] && latestSorted == false) {
            latestSorted = true;
            console.log(`${Date(d)}: -I- Sorted latest trip (2nd last)`);
        }
        if (lowestTimeTrip == finalPlannedData.trips[0] && soonestSorted == false) {
            soonestSorted = true;
            console.log(`${Date(d)}: -I- Sorted soonest trip`);
        } else if (lowestTimeTrip == finalPlannedData.trips[1] && soonestSorted == false) {
            soonestSorted = true;
            console.log(`${Date(d)}: -I- Sorted soonest trip (2nd)`);
        }
        if (soonestSorted == true && latestSorted == true && loopNum >= 20) {
            bothSorted = true;
            console.log(`${Date(d)}: -I- Sorted soonest and latest trips`);
        }
        loopNum += 1;
    }
    console.log(`${Date(d)}: -I- Trips sorted after ${loopNum} loops. soonestSorted: ${soonestSorted}, latestSorted: ${latestSorted}, bothSorted: ${bothSorted}`);
    return finalPlannedData;
}

async function getLowestTime(finalPlannedData, year, month, day) {
    let val;
    let previousTime;
    let currentTime;
    for (let index = 0; index < finalPlannedData.trips.length; index++) {
        currentTime = `${year}-${month}-${day}T${finalPlannedData[`${finalPlannedData.trips[index]}`].departure_time.substr(0, 5)}`;
        currentTime = new Date(currentTime);
        if (index == 0) {
            val = finalPlannedData.trips[index];
        }
        if (currentTime < previousTime) {
            val = finalPlannedData.trips[index];
        }
        previousTime = currentTime;
    }
    return val;
}

async function getHighestTime(finalPlannedData, year, month, day) {
    let val;
    let previousTime;
    let currentTime;
    for (let index = 0; index < finalPlannedData.trips.length; index++) {
        currentTime = `${year}-${month}-${day}T${finalPlannedData[`${finalPlannedData.trips[index]}`].departure_time.substr(0, 5)}`;
        currentTime = new Date(currentTime);
        if (index == 0) {
            val = finalPlannedData.trips[index];
        }
        if (currentTime > previousTime) {
            val = finalPlannedData.trips[index];
        }
        previousTime = currentTime;
    }
    return val;
}

async function shift(input, from, to) {
    let numberOfDeletedElm = 1;
    const elm = input.splice(from, numberOfDeletedElm)[0];
    numberOfDeletedElm = 0;
    input.splice(to, numberOfDeletedElm, elm);
    return input;
}