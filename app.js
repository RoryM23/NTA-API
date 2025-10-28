const express = require('express');
const app = express();
const { api_key } = require("./config/config.json");
let csvToJson = require('convert-csv-to-json');
let stop_times = csvToJson.fieldDelimiter(',').getJsonFromCsv("./config/GTFS/stop_times.csv");
const { routes } = require("./config/GTFS/routes.json");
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

async function getStopData(res, stop) {
    let d = Date.now();
    let Data;
    let lastUpdate;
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
                plannedTimes[`${trip.trip.trip_id}`].real_time = true;
                if (trip.stop_time_update != undefined || trip.stop_time_update != null) {
                    for (let index = 0; index < trip.stop_time_update.length; index++) {
                        if (trip.stop_time_update[index].stop_id == stopInfo.stop_id && trip.stop_time_update[index].schedule_relationship != `SKIPPED`) {
                            console.log(`${Date(d)}: -I- got gtfs data for route ${plannedTimes[`${trip.trip.trip_id}`].route_name} at stop ${stopInfo.stop_name}`);
                            if (trip.stop_time_update[index].departure != null || trip.stop_time_update[index].departure != undefined) {
                                console.log(`${Date(d)}: -I- calculating delay to planned time`);
                                plannedTimes = await addDelay(plannedTimes, trip, index);
                            }
                        }
                    }
                }
            }
        }
    }
    plannedTimes = await getMinsToDeparture(plannedTimes);
    plannedTimes = await sortByMins(plannedTimes);
    for (let index = 0; index < plannedTimes.trips.length; index++) {
        let tripId = plannedTimes.trips[index];
        let trip = plannedTimes[`${tripId}`];
        if (num_trips < 3 && plannedTimes[`${tripId}`].real_time == true && (plannedTimes[`${tripId}`].mins_to_departure > 0 || plannedTimes[`${tripId}`].mins_to_departure == `now`)) {
            if (temp_trips.length > 0) {
                if (trip.mins_to_departure < temp_trips[num_trips - 1].mins_to_departure && temp_trips.length < 3) {
                    temp_trips[num_trips - 1] = trip;
                } else {
                    temp_trips.push(trip);
                    num_trips += 1;
                    console.log(`${Date(d)}: -I- add arrival ${num_trips}/3 to list`);
                }
            } else {
                temp_trips.push(trip);
                num_trips += 1;
                console.log(`${Date(d)}: -I- add arrival ${num_trips}/3 to list`);
            }
        }
    }
    if (temp_trips.length < 3 && temp_trips.length > 0) {
        for (let index = 0; index < plannedTimes.trips.length; index++) {
            let tripId = plannedTimes.trips[index];
            let trip = plannedTimes[`${tripId}`];
            if (temp_trips.length < 3 && trip.mins_to_departure > temp_trips[num_trips - 1].mins_to_departure && plannedTimes[`${tripId}`].real_time == false && (plannedTimes[`${tripId}`].mins_to_departure > 0 || plannedTimes[`${tripId}`].mins_to_departure == `now`)) {
                temp_trips.push(trip);
                num_trips += 1;
                console.log(`${Date(d)}: -I- add arrival ${num_trips}/3 to list`);
            }
        }
    } else {
        for (let index = 0; index < plannedTimes.trips.length; index++) {
            let tripId = plannedTimes.trips[index];
            let trip = plannedTimes[`${tripId}`];
            if (temp_trips.length < 3 && (plannedTimes[`${tripId}`].mins_to_departure > 0 || plannedTimes[`${tripId}`].mins_to_departure == `now`)) {
                temp_trips.push(trip);
                num_trips += 1;
                console.log(`${Date(d)}: -I- add arrival ${num_trips}/3 to list`);
            }
        }
    }

    return temp_trips;
}

async function findCurrentTrips(stopInfo) {
    let d = Date.now();

    const now = new Date(Date.now());
    let earlyTime = new Date(Date.now());
    earlyTime.setHours(now.getHours() - parseInt(1));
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
    let finalPlannedData = { trips: [] };

    console.log(`${Date(d)}: -I- searching planned stop departures with next 2 hours, from: ${now} until: ${targetTime}`);
    temp_trips = await getPlannedDepartures(stop_times, temp_trips, stopInfo, targetTime, time, year, month, currentDay, now);

    console.log(`${Date(d)}: -I- refining found trips`);
    for (let index = 0; index < temp_trips.length; index++) {
        let stop = temp_trips[index];
        temp_trips_filtered.push(stop);
        finalPlannedData.trips.push(stop.trip_id);
        finalPlannedData[`${stop.trip_id}`] = {
            "trip_id": `${stop.trip_id}`,
            "stop_id": `${stop.stop_id}`,
            "route_id": `tbd`,
            "route_name": `tbd`,
            "operating_day": `tbd`,
            "departure_time": `${stop.departure_time}`,
            "mins_to_departure": `tbd`,
            "stop_headsign": `${stop.stop_headsign}`,
            "real_time": false,
        };
    }

    finalPlannedData = await setOperatingDay(finalPlannedData, stopInfo, targetTime, time, year, month, currentDay, now);
    finalPlannedData = await getStopHeadsign(finalPlannedData);
    finalPlannedData = await getStopRoute(finalPlannedData);
    finalPlannedData = await sortTripsByDeparture(finalPlannedData, year, month, currentDay);
    finalPlannedData = await getMinsToDeparture(finalPlannedData);
    console.log(`${Date(d)}: -I- final trip list complied: ` + finalPlannedData.trips);
    return finalPlannedData;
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
        for (let index = 0; index < finalPlannedData.trips.length / 6; index++) {
            if (lowestTimeTrip == finalPlannedData.trips[index] && soonestSorted == false) {
                soonestSorted = true;
                console.log(`${Date(d)}: -I- Sorted soonest trip at index: ${index}`);
            }
        }
        for (let index = finalPlannedData.trips.length; index > (finalPlannedData.trips.length / 6) * 5; index--) {
            if (highestTimeTrip == finalPlannedData.trips[index] && latestSorted == false) {
                latestSorted = true;
                console.log(`${Date(d)}: -I- Sorted latest trip at index: ${index}`);
            }
        }
        if (soonestSorted == true && latestSorted == true && loopNum >= (finalPlannedData.trips.length * 2)) {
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
            previousTime = currentTime;
        }
        if (currentTime < previousTime) {
            val = finalPlannedData.trips[index];
            previousTime = currentTime;
        }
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
            previousTime = currentTime;
        }
        if (currentTime > previousTime) {
            val = finalPlannedData.trips[index];
            previousTime = currentTime;
        }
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

async function getStopHeadsign(finalPlannedData) {
    let d = Date.now();
    console.log(`${Date(d)}: -I- Setting Destinations for trips`);
    for (let index = 0; index < finalPlannedData.trips.length; index++) {
        let tripId = finalPlannedData.trips[index];
        for (let index = 0; index < planned_trips.length; index++) {
            if (tripId == planned_trips[index].trip_id) {
                finalPlannedData[`${tripId}`].stop_headsign = planned_trips[index].trip_headsign;
                finalPlannedData[`${tripId}`].route_id = planned_trips[index].route_id;
            }
        }
    }
    return finalPlannedData;
}

async function getStopRoute(finalPlannedData) {
    let d = Date.now();
    console.log(`${Date(d)}: -I- Setting route names for trips`);
    for (let index = 0; index < finalPlannedData.trips.length; index++) {
        let tripId = finalPlannedData.trips[index];
        let stop = finalPlannedData[`${tripId}`];
        for (let index = 0; index < routes.length; index++) {
            if (stop.route_id == routes[index].route_id) {
                finalPlannedData[`${tripId}`].route_name = routes[index].route_short_name;
            }
        }
    }
    return finalPlannedData;
}

async function getPlannedDepartures(stop_times, temp_trips, stopInfo, targetTime, time, year, month, currentDay, now) {
    let d = Date.now();
    let tempTrips = [];
    tempTrips = temp_trips;
    for (let index = 0; index < stop_times.length; index++) {
        let stop = stop_times[index];
        if (stop.stop_id == stopInfo.stop_id && stop.pickup_type == 0) {
            if (parseInt(stop.departure_time.substr(0, 2)) >= 24) {
                time = `${year}-${month}-${currentDay + 1}T${parseInt(stop.departure_time.substr(0, 2)) - 24}${stop.departure_time.substr(2, 5)}`;
                time = new Date(time);
            } else {
                time = `${year}-${month}-${currentDay}T${stop.departure_time.substr(0, 5)}`;
                time = new Date(time);
            }
            if (time < targetTime && time >= now) {
                tempTrips.push(stop);
                console.log(`${Date(d)}: -I- found stop departure with next 2 hours, on trip ${stop.trip_id}`);
            }
        }
    }
    return tempTrips;
}

async function setOperatingDay(finalPlannedData, stopInfo, targetTime, time, year, month, currentDay, now) {
    let d = Date.now();
    console.log(`${Date(d)}: -I- setting operating days and correcting time after midnight`);
    for (let index = 0; index < finalPlannedData.trips.length; index++) {
        if (parseInt(finalPlannedData[`${finalPlannedData.trips[index]}`].departure_time.substr(0, 2)) < 24) {
            finalPlannedData[`${finalPlannedData.trips[index]}`].operating_day = `${year}-${month}-${currentDay}`;
            finalPlannedData[`${finalPlannedData.trips[index]}`].departure_time = `${finalPlannedData[`${finalPlannedData.trips[index]}`].departure_time.substr(0, 5)}`;
        } else {
            finalPlannedData[`${finalPlannedData.trips[index]}`].operating_day = `${year}-${month}-${currentDay + 1}`;
            if (parseInt(finalPlannedData[`${finalPlannedData.trips[index]}`].departure_time.substr(0, 2)) >= 24) {
                finalPlannedData[`${finalPlannedData.trips[index]}`].departure_time = `${parseInt(finalPlannedData[`${finalPlannedData.trips[index]}`].departure_time.substr(0, 2)) - 24}${finalPlannedData[`${finalPlannedData.trips[index]}`].departure_time.substr(2, 3)}`;
            }
        }
    }
    console.log(`${Date(d)}: -I- Finished setting operating day`);
    return finalPlannedData;
}

async function getMinsToDeparture(finalPlannedData) {
    let d = Date.now();
    let time;
    const now = new Date(Date.now());
    console.log(`${Date(d)}: -I- setting mins until departure`);
    for (let index = 0; index < finalPlannedData.trips.length; index++) {
        time = `${finalPlannedData[`${finalPlannedData.trips[index]}`].operating_day}T${finalPlannedData[`${finalPlannedData.trips[index]}`].departure_time}`;
        time = new Date(time);
        let mins = Math.floor((time - now) / 60000);
        if (mins == 0 || mins == null) {
            mins = "now";
        }
        finalPlannedData[`${finalPlannedData.trips[index]}`].mins_to_departure = mins;
    }
    console.log(`${Date(d)}: -I- Finished setting mins until departure`);
    return finalPlannedData;
}

async function addDelay(plannedTimes, trip, index) {
    if (parseInt((trip.stop_time_update[index].departure.delay)) > 0) {
        let newTime = parseInt(plannedTimes[`${trip.trip.trip_id}`].departure_time.substr(3, 2)) + parseInt((trip.stop_time_update[index].departure.delay));
        if (newTime > 60) {
            let newMins = 60 * ((newTime % 60) / 100);
            if (Math.floor(newMins) < 10) {
                newMins = `0${Math.floor(newMins)}`;
            } else {
                newMins = `${Math.floor(newMins)}`;
            }
            let newHours = parseInt(plannedTimes[`${trip.trip.trip_id}`].departure_time.substr(0, 2)) + Math.floor(newTime / 60);
            if (newHours >= 24) {
                plannedTimes[`${trip.trip.trip_id}`].departure_time = `0${newHours - 24}:${newMins}`;
                plannedTimes[`${trip.trip.trip_id}`].operating_day = `${plannedTimes[`${trip.trip.trip_id}`].operating_day.substr(0, 9)}${parseInt(plannedTimes[`${trip.trip.trip_id}`].operating_day.substr(8, 1)) + 1}`;
            } else {
                plannedTimes[`${trip.trip.trip_id}`].departure_time = `${newHours}:${newMins}`;
            }
        } else {
            if (Math.floor(newTime) < 10) {
                newTime = `0${Math.floor(newTime)}`;
            } else {
                newTime = `${Math.floor(newTime)}`;
            }
            plannedTimes[`${trip.trip.trip_id}`].departure_time = `${parseInt(plannedTimes[`${trip.trip.trip_id}`].departure_time.substr(0, 2))}:${Math.floor(newTime)}`;
        }
    }
    return plannedTimes;
}

async function sortByMins(finalPlannedData) {
    let d = Date.now();
    let previousMins;
    let currentMins;
    let highestMinsTrip = await getHighestMins(finalPlannedData);
    console.log(`${Date(d)}: -I- Latest trip by mins with real time: ` + highestMinsTrip);
    let lowestMinsTrip = await getLowestMins(finalPlannedData);
    console.log(`${Date(d)}: -I- Soonest trip by mins with real time: ` + lowestMinsTrip);

    let latestSorted = false;
    let less = false;
    let soonestSorted = false;
    let bothSorted = false;
    let loopNum = 0;
    console.log(`${Date(d)}: -I- Starting trip sorting`);
    while (bothSorted == false) {
        for (let index = 0; index < finalPlannedData.trips.length; index++) {
            if (finalPlannedData[`${finalPlannedData.trips[index]}`].mins_to_departure != undefined) {
                currentMins = finalPlannedData[`${finalPlannedData.trips[index]}`].mins_to_departure;
                if (currentMins < previousMins) {
                    less = true;
                } else if (currentMins == `now`) {
                    less = true;
                }
                if (less && index != 0) {
                    finalPlannedData.trips = await shift(finalPlannedData.trips, index, index - 1);
                }
                previousMins = currentMins;
            }
        }
        for (let index = 0; index < finalPlannedData.trips.length / 6; index++) {
            if (lowestMinsTrip == finalPlannedData.trips[index] && soonestSorted == false) {
                soonestSorted = true;
                console.log(`${Date(d)}: -I- Sorted soonest trip with real time at index: ${index}`);
            }
        }
        for (let index = finalPlannedData.trips.length; index > (finalPlannedData.trips.length / 6) * 5; index--) {
            if (highestMinsTrip == finalPlannedData.trips[index] && latestSorted == false) {
                latestSorted = true;
                console.log(`${Date(d)}: -I- Sorted latest trip with real time at index: ${index}`);
            }
        }
        if (soonestSorted == true && latestSorted == true && loopNum >= (finalPlannedData.trips.length * 2)) {
            bothSorted = true;
            console.log(`${Date(d)}: -I- Sorted soonest and latest trips with real time`);
        }
        loopNum += 1;
    }
    console.log(`${Date(d)}: -I- Trips with real time sorted after ${loopNum} loops. soonestSorted: ${soonestSorted}, latestSorted: ${latestSorted}, bothSorted: ${bothSorted}`);
    return finalPlannedData;
}

async function getLowestMins(finalPlannedData) {
    let plannedTimes = finalPlannedData;
    let val;
    let previousMins;
    let currentMins;
    for (let index = 0; index < plannedTimes.trips.length; index++) {
        if (plannedTimes[`${plannedTimes.trips[index]}`].mins_to_departure != undefined) {

            currentMins = plannedTimes[`${plannedTimes.trips[index]}`].mins_to_departure;
            if (index == 0) {
                val = plannedTimes.trips[index];
                previousMins = currentMins;
            }
            if (currentMins < previousMins) {
                val = plannedTimes.trips[index];
                previousMins = currentMins;
            }
        }
    }
    return val;
}

async function getHighestMins(finalPlannedData) {
    let plannedTimes = finalPlannedData;
    let val;
    let previousMins;
    let currentMins;
    for (let index = 0; index < plannedTimes.trips.length; index++) {
        if (plannedTimes[`${plannedTimes.trips[index]}`].mins_to_departure != undefined) {
            currentMins = plannedTimes[`${plannedTimes.trips[index]}`].mins_to_departure;
            if (index == 0) {
                val = plannedTimes.trips[index];
                previousMins = currentMins;
            }
            if (currentMins > previousMins) {
                val = plannedTimes.trips[index];
                previousMins = currentMins;
            }
        }
    }
    return val;
}