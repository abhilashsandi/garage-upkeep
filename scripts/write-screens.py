"""Writes the upkeep team's screen files. Run once; the JSON files are the source after that."""
import json, os

def put(path, obj):
    os.makedirs(os.path.dirname(path) or '.', exist_ok=True)
    with open(path, 'w', encoding='utf8', newline='\n') as f:
        json.dump(obj, f, indent=2)
        f.write('\n')

S = lambda p: {"$state": p}
B = lambda p: {"$bindState": p}

put('screens/upkeep.list.json', {
  "id": "upkeep.list", "title": "Upkeep", "permission": "upkeep:read",
  "params": {"status": {"type": "choice", "choices": ["requested", "scheduled", "done"]}, "after": {"type": "text"}},
  "query": "query ($status: String, $after: String) { serviceRequests(status: $status, first: 20, after: $after) { rows { id title status requestedOn vehicleId } next } requestStats { label count } }",
  "layout": {"root": "page", "elements": {
    "page": {"type": "Stack", "props": {"gap": "lg"}, "children": ["head", "insights", "empty", "table", "pager"]},
    "head": {"type": "Stack", "props": {"direction": "horizontal", "gap": "md"}, "children": ["title", "ask"]},
    "title": {"type": "Heading", "props": {"text": "Upkeep", "subtitle": "Service requests for your vehicles."}},
    "ask": {"type": "Link", "props": {"label": "Ask for service", "screen": "upkeep.request"}, "requires": "upkeep:request"},
    "insights": {"type": "Chart", "props": {"title": "Requests by status", "rows": S("/requestStats"), "label": "label", "value": "count"}, "flag": "upkeep-insights"},
    "empty": {"type": "EmptyState", "props": {"title": "No service requests", "message": "Ask for service from a vehicle's page."}, "visible": {"$state": "/serviceRequests/rows", "empty": True}},
    "table": {"type": "DataTable", "props": {"rows": S("/serviceRequests/rows"), "columns": [{"field": "title", "label": "What"}, {"field": "status", "label": "Status"}, {"field": "requestedOn", "label": "Asked on", "format": "date"}], "open": {"screen": "vehicles.detail", "idField": "vehicleId", "param": "id"}}, "visible": {"$state": "/serviceRequests/rows", "empty": False}},
    "pager": {"type": "Pager", "props": {"next": S("/serviceRequests/next")}, "visible": {"$state": "/serviceRequests/next"}},
  }},
})

put('screens/upkeep.recalls.json', {
  "id": "upkeep.recalls", "title": "Recalls", "permission": "upkeep:read",
  "params": {"make": {"type": "text"}, "model": {"type": "text"}, "year": {"type": "number"}},
  "query": "query ($make: String, $model: String, $year: Int) { recallsFor(make: $make, model: $model, year: $year, first: 10) { id title component reportedOn summary recorded } }",
  "layout": {"root": "page", "state": {"form": {"make": S("/params/make"), "model": S("/params/model"), "year": S("/params/year")}}, "elements": {
    "page": {"type": "Stack", "props": {"gap": "lg"}, "children": ["head", "form", "none", "list"]},
    "head": {"type": "Heading", "props": {"text": "Safety recalls", "subtitle": "Look up any vehicle in the national recall database."}},
    "form": {"type": "Form", "props": {"submitLabel": "Look up"}, "children": ["make", "model", "year"], "on": {"submit": {"action": "setParams", "params": {"params": {"make": S("/form/make"), "model": S("/form/model"), "year": S("/form/year")}}}}},
    "make": {"type": "TextField", "props": {"name": "make", "label": "Make", "placeholder": "Ford", "value": B("/form/make")}},
    "model": {"type": "TextField", "props": {"name": "model", "label": "Model", "placeholder": "F-150", "value": B("/form/model")}},
    "year": {"type": "NumberField", "props": {"name": "year", "label": "Year", "value": B("/form/year"), "min": 1950, "max": 2030}},
    "none": {"type": "EmptyState", "props": {"title": "Enter a make, model and year", "message": "We show the recalls the national database knows about."}, "visible": {"$state": "/recallsFor", "empty": True}},
    "list": {"type": "DataList", "props": {"title": "Recalls found", "rows": S("/recallsFor"), "primary": "title", "secondary": {"field": "reportedOn", "format": "date"}, "empty": "No recalls found."}, "visible": {"$state": "/recallsFor", "empty": False}},
  }},
})

put('screens/upkeep.request.json', {
  "id": "upkeep.request", "title": "Ask for service", "permission": "upkeep:request",
  "params": {"vehicleId": {"type": "id"}},
  "actions": {"request": {"mutation": "mutation ($input: ServiceRequestInput!) { requestService(input: $input) { request { id } problems { field message } } }", "permission": "upkeep:request", "offline": True, "then": {"navigate": {"screen": "upkeep.list"}, "message": "Service requested"}}},
  "layout": {"root": "page", "state": {"form": {"vehicleId": S("/params/vehicleId"), "title": "", "notes": "", "preferredDay": ""}}, "elements": {
    "page": {"type": "Stack", "props": {"gap": "lg"}, "children": ["head", "form"]},
    "head": {"type": "Heading", "props": {"text": "Ask for service", "subtitle": "Tell us what the vehicle needs."}},
    "form": {"type": "Form", "props": {"submitLabel": "Send request"}, "children": ["vehicle", "title", "notes", "day"], "on": {"submit": {"action": "submit", "params": {"name": "request"}}}},
    "vehicle": {"type": "TextField", "props": {"name": "vehicleId", "label": "Vehicle id", "help": "Open the vehicle's page and use Ask for service to fill this in.", "value": B("/form/vehicleId")}},
    "title": {"type": "Select", "props": {"name": "title", "label": "What does it need?", "value": B("/form/title"), "options": [{"value": "", "label": "Choose…"}, {"value": "Oil change", "label": "Oil change"}, {"value": "Tires", "label": "Tires"}, {"value": "Brakes", "label": "Brakes"}, {"value": "Something else", "label": "Something else"}]}},
    "notes": {"type": "TextArea", "props": {"name": "notes", "label": "Notes (optional)", "value": B("/form/notes"), "maxLength": 500}},
    "day": {"type": "DateField", "props": {"name": "preferredDay", "label": "Preferred day", "help": "Online booking is new. We will try to fit it.", "value": B("/form/preferredDay")}, "flag": "upkeep-online-booking"},
  }},
})
print('screens written')
