const http = require('http');
const https = require('https');
const fs = require('fs');
const crypto = require("crypto");

const port = 3013; 
const server = http.createServer();
const all_sessions = [];

const { client_id, client_secret, scope, api_football_key } = require("./auth/credentials1.json");
console.log({ client_id, client_secret, scope, api_football_key });

server.on("listening", listen_handler);
server.listen(port);
function listen_handler() {
  console.log(`Now Listening on Port ${port}`);
}

server.on("request", request_handler);
function request_handler(req, res) {
  console.log(`New Request from ${req.socket.remoteAddress} for ${req.url}`);

  if (req.url === "/") {
    const form = fs.createReadStream("html/index.html");
    res.writeHead(200, { "Content-Type": "text/html" });
    form.pipe(res);
  } 
  else if (req.url === "/submit_preferences" && req.method === "POST") {
    process_stream(req, function (body) {
      const parsedData = parse_form_data(body);

      if (is_valid_data(parsedData)) {
        const state = crypto.randomBytes(20).toString("hex");
        all_sessions.push({
          league: parsedData.league,
          season: parsedData.season,
          state: state,
        });
        console.log("User Preferences Received:", parsedData);
        console.log("Redirecting user to Google...");

        redirect_to_google(state, res);
      } else {
        respond_with_error(res);
      }
    });
  } 
  else if (req.url.startsWith("/receive_code") && req.method === "GET") {
    handle_google_redirect(req, res);
  }
  else {
    not_found(res);
  }
}

function not_found(res) {
  res.writeHead(404, { "Content-Type": "text/html" });
  res.end(`<h1>404 Not Found</h1>`);
}

function process_stream(req, callback) {
  let body = "";
  req.on("data", function (chunk) {
    body += chunk.toString();
  });
  req.on("end", function () {
    callback(body);
  });
}

function parse_form_data(body) {
  const params = new URLSearchParams(body);
  return {
    league: params.get("league"),
    season: params.get("season"),
  };
}

function is_valid_data(data) {
  return data.league && data.season;
}

function respond_with_success(res, data) {
  res.writeHead(200, { "Content-Type": "text/html" });
  res.end(
    `<h1>Preferences Received</h1>
     <p><strong>League:</strong> ${data.league}</p>
     <p><strong>Season:</strong> ${data.season}</p>`
  );
}

function respond_with_error(res) {
  res.writeHead(400, { "Content-Type": "text/html" });
  res.end(
    `<h1>400 Bad Request</h1>
     <p>All fields (league, season, and team) are required.</p>`
  );
}

function redirect_to_google(state, res) {
  
  const redirect_uri = "http://localhost:3013/receive_code";
  const response_type = "code";

  const google_auth_url = `https://accounts.google.com/o/oauth2/v2/auth?client_id=${client_id}&redirect_uri=${encodeURIComponent(
    redirect_uri
  )}&response_type=${response_type}&scope=${encodeURIComponent(
    scope
  )}&state=${state}`;

  res.writeHead(302, { Location: google_auth_url });
  res.end();
}

function handle_google_redirect(req, res) {
  const url = new URL(req.url, `https://${req.headers.host}`);
  const code = url.searchParams.get("code");
  const state = url.searchParams.get("state");

  const session = all_sessions.find((session) => session.state === state);

  if (!session) {
    res.writeHead(400, { "Content-Type": "text/html" });
    res.end(
      `<h1>400 Bad Request</h1>
       <p>Invalid or expired state parameter.</p>`
    );
    return;
  }

  console.log("Authorization Code Received:", code);
  console.log("State Validated for Session:", session);

  const token_endpoint = "https://oauth2.googleapis.com/token";
  const redirect_uri = "http://localhost:3013/receive_code";

  const post_data = new URLSearchParams({
    code: code,
    client_id: client_id,
    client_secret: client_secret,
    redirect_uri: redirect_uri,
    grant_type: "authorization_code",
  });

  const options = {
    method: "POST",
    headers: {
      "Content-Type": "application/x-www-form-urlencoded",
      "Content-Length": post_data.toString().length,
    },
  };

  const token_request = https.request(token_endpoint, options, (token_res) => {
    let body = "";
    token_res.on("data", (chunk) => {
      body += chunk.toString();
    });

    token_res.on("end", () => {
      const token_data = JSON.parse(body);
      if (token_data.access_token) {
        console.log("Access Token Received:", token_data.access_token);

        session.access_token = token_data.access_token;

        fetch_matches_after_google_auth(session, res);
      } else {
        console.error("Failed to retrieve access token:", token_data);
        res.writeHead(500, { "Content-Type": "text/html" });
        res.end(
          `<h1>500 Internal Server Error</h1>
           <p>Failed to retrieve access token. Please try again later.</p>`
        );
      }
    });
  });

  token_request.on("error", (error) => {
    console.error("Error during token request:", error);
    res.writeHead(500, { "Content-Type": "text/html" });
    res.end(
      `<h1>500 Internal Server Error</h1>
       <p>Failed to retrieve access token due to a network error.</p>`
    );
  });

  token_request.write(post_data.toString());
  token_request.end();
}

function fetch_matches_after_google_auth(session, res) {
  fetch_football_matches(session.league, session.season, session.team, (err, matches) => {
    if (err) {
      console.error("Error fetching matches:", err);
      res.writeHead(500, { "Content-Type": "text/html" });
      res.end("<h1>500 Internal Server Error</h1><p>Could not fetch matches.</p>");
    } else if (!matches || matches.length === 0) {
      res.writeHead(200, { "Content-Type": "text/html" });
      res.end("<h1>No Matches Found</h1><p>There are no matches for your preferences.</p>");
      return;
    } else {
      const firstMatch = matches[0];
      const matchDate = firstMatch.fixture.date;
      const homeTeam = firstMatch.teams.home.name;
      const awayTeam = firstMatch.teams.away.name;
      const leagueName = firstMatch.league.name;

      const eventDetails = {
        summary: `Start of the ${leagueName} ${session.season} Season`,
        start: { dateTime: matchDate },
        end: {
          dateTime: new Date(
            new Date(matchDate).getTime() + 2 * 60 * 60 * 1000 
          ).toISOString(),
        },
        description: `Opening match: ${homeTeam} vs. ${awayTeam}`,
      };

      send_to_google_calendar(eventDetails, session.access_token, res);

      res.writeHead(200, { "Content-Type": "text/html" });
      res.end(
      `<h1>Match Results</h1>` +
      matches.map((match) => `<p>${match.fixture.date}: ${match.teams.home.name} vs ${match.teams.away.name}</p>`).join(""));
    }
  });
}

function fetch_football_matches(league, season, team, callback) {
  
  const options = {
      hostname: 'v3.football.api-sports.io',
      path: `/fixtures?league=${league}&season=${season}`,
      headers: { 'x-apisports-key': api_football_key  },
  };

  const req = https.get(options, (res) => {
      let body = '';

      res.on('data', (chunk) => {
          body += chunk;
      });

      res.on('end', () => {
          try {
              const responseData = JSON.parse(body);
              const matches = responseData?.response?.filter((match) => match.fixture);

              callback(null, matches);
          } catch (error) {
              callback(error, null);
          }
      });
  });

  req.on('error', (error) => {
      callback(error, null);
  });

  req.end();
}

function send_to_google_calendar(eventDetails, accessToken, res) {
  const options = {
    hostname: "www.googleapis.com",
    path: "/calendar/v3/calendars/primary/events",
    method: "POST",
    headers: {
      "Authorization": `Bearer ${accessToken}`,
      "Content-Type": "application/json",
    },
  };

  const req = https.request(options, (calendarRes) => {
    let body = "";

    calendarRes.on("data", (chunk) => {
      body += chunk.toString();
    });

    calendarRes.on("end", () => {
      if (calendarRes.statusCode === 200 || calendarRes.statusCode === 201) {
        console.log("Event added to Google Calendar successfully!");
      } else {
        console.error("Failed to add event to Google Calendar:", body);
      }
    });
  });

  req.on("error", (error) => {
    console.error("Error sending event to Google Calendar:", error);
  });

  req.write(JSON.stringify(eventDetails));
  req.end();
}
