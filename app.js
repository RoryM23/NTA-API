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

async function getStopData(res, stop) {
    let d = Date.now();
    let Data;
    const stopInfo = await getStopID(stop);
    try {
        const response = await fetch("https://api.nationaltransport.ie/gtfsr/v2/gtfsr?format=json", {
            method: "GET",
            headers: {
                "x-api-key": api_key
            }
        })
            .then(response => response.json())
            .then(data => Data = data);
        let trips = await useStopData(Data, stopInfo);
        if (trips.length == 0) {
            console.log(`${Date(d)}: -W- No trips found for stop`);
            return res.status(202).json({ message: 'No trips found for stop' });
        } else {
            console.log(`${Date(d)}: -I- sent trip data`);
            return res.status(200).json(trips);
        }
    } catch (error) {
        console.error(`${Date(d)}: -E- Error:`, error);
        return res.status(404).json({ message: 'Task not found', error: error });
    }
}

async function useStopData(Data, stopInfo) {
    let d = Date.now();
    const trips = Data.entity;
    let temp_trips = [];
    let num_trips = 0;

    console.log(`${Date(d)}: -I- searching for trip with stop_id: ${stopInfo.stop_id}`);
    for (let index = 0; index < trips.length; index++) {
        let trip = trips[index].trip_update;
        if (trip.stop_time_update != null) {
            if (trip.stop_time_update[0].stop_id == stopInfo.stop_id && num_trips < 3) {
                temp_trips.push(trip);
                num_trips += 1;
                console.log(`${Date(d)}: -I- got gtfs data for ${stopInfo.stop_name}`);
            }
        }
    }

    return temp_trips;
}