(function () {
    "use strict";

    var REGISTRATION_MODULE = "Event_Registrations";
    var EVENT_MODULE = "Party_Events";
    var PAGE_SIZE = 50;
    var API_PAGE_SIZE = 200;
    var MAX_API_PAGES = 50;
    var REQUEST_TIMEOUT_MS = 20000;
    var SAVE_BATCH_SIZE = 100;

    var MODULES = {
        families: {
            entity: "Families",
            fields: "id, Name, Email, Primary_Phone, Family_Status",
            statusField: "Family_Status",
            statusLabel: "Family Status",
            // Fallback for profiles that cannot read field metadata.
            statuses: [
                { label: "Request", values: ["Request"] },
                { label: "New Submission", values: ["New Submission"] },
                { label: "Temporarily", values: ["Temporarily"] },
                { label: "Out of Area", values: ["Out of Area"] },
                { label: "Provisional", values: ["Provisional Acceptance", "Provisional"] },
                { label: "Accepted - Active", values: ["Accepted", "Accepted - Active"] },
                { label: "Inactive", values: ["Inactive"] },
                { label: "Rejected", values: ["Rejected"] },
                { label: "Form Re-Submitted", values: ["Form Submitted", "Form Re-Submitted"] }
            ]
        },
        patients: {
            entity: "Patientt",
            fields: "id, Name, Date_of_Birth, Age, Family, Family.Family_Status",
            statusField: "Family.Family_Status"
        },
        volunteers: {
            entity: "Volunteers",
            fields: "id, Name, Volunteer_Status",
            statusField: "Volunteer_Status",
            statusLabel: "Volunteer Status",
            statuses: [
                { label: "New", values: ["New"] },
                { label: "Active", values: ["Active"] },
                { label: "Center", values: ["Center"] },
                { label: "Not Active", values: ["Not Active"] },
                { label: "Not Approved", values: ["Declined", "Not Approved"] }
            ]
        }
    };

    var state = {
        eventId: "",
        eventName: "Event",
        activeTab: "patients",
        page: 1,
        search: "",
        statusFilters: {
            families: "",
            patients: "",
            volunteers: ""
        },
        records: [],
        moreRecords: false,
        loading: false,
        saving: false,
        removing: false,
        removingRegistrationId: "",
        started: false,
        statusRequests: new Set(),
        requestNumber: 0,
        selected: new Map(),
        views: new Map(),
        activeView: null,
        fallbackDirectories: new Map(),
        registrationIds: new Map(),
        eventContext: null
    };

    var elements = {};

    function byId(id) {
        return document.getElementById(id);
    }

    function cacheElements() {
        elements.app = byId("app");
        elements.eventName = byId("event-name");
        elements.selectPageButton = byId("select-page-button");
        elements.clearSelectionButton = byId("clear-selection-button");
        elements.searchForm = byId("search-form");
        elements.searchInput = byId("search-input");
        elements.statusFilter = byId("status-filter");
        elements.resultSummary = byId("result-summary");
        elements.selectionSummary = byId("selection-summary");
        elements.loadingState = byId("loading-state");
        elements.loadingText = byId("loading-text");
        elements.errorState = byId("error-state");
        elements.errorMessage = byId("error-message");
        elements.retryButton = byId("retry-button");
        elements.emptyState = byId("empty-state");
        elements.emptyMessage = byId("empty-message");
        elements.tableContainer = byId("table-container");
        elements.tableHead = byId("table-head");
        elements.tableBody = byId("table-body");
        elements.pageLabel = byId("page-label");
        elements.previousButton = byId("previous-button");
        elements.nextButton = byId("next-button");
        elements.notice = byId("notice");
        elements.doneButton = byId("done-button");
        elements.saveButton = byId("save-button");
        elements.tabButtons = Array.prototype.slice.call(
            document.querySelectorAll(".tab-button")
        );
    }

    function addEventListeners() {
        elements.tabButtons.forEach(function (button) {
            button.addEventListener("click", function () {
                changeTab(button.getAttribute("data-tab"));
            });
        });

        elements.searchForm.addEventListener("submit", function (event) {
            event.preventDefault();
            applySearch();
        });

        elements.searchInput.addEventListener("search", function () {
            if (String(elements.searchInput.value || "").trim() === "") {
                clearSearch();
            }
        });

        elements.statusFilter.addEventListener("change", function () {
            if (state.saving || state.removing || state.loading) {
                return;
            }
            state.statusFilters[state.activeTab] = String(elements.statusFilter.value || "");
            state.page = 1;
            loadPage();
        });

        elements.selectPageButton.addEventListener("click", selectCurrentPage);
        elements.clearSelectionButton.addEventListener("click", clearSelection);
        elements.retryButton.addEventListener("click", function () {
            loadPage();
        });
        elements.previousButton.addEventListener("click", previousPage);
        elements.nextButton.addEventListener("click", nextPage);
        elements.saveButton.addEventListener("click", saveRegistrations);
        elements.doneButton.addEventListener("click", closeWidget);
    }

    function initialize() {
        cacheElements();
        addEventListeners();
        populateStatusFilter();
        render();

        if (!window.ZOHO || !ZOHO.embeddedApp) {
            showFatalError(
                "The Zoho Widget SDK did not load. Open this widget from its CRM button."
            );
            return;
        }

        ZOHO.embeddedApp.on("PageLoad", function (pageData) {
            startFromPageData(pageData || {});
        });

        ZOHO.embeddedApp.init();

        window.setTimeout(function () {
            if (!state.started) {
                var queryId = getQueryEventId();
                if (queryId) {
                    startWithEventId(queryId);
                } else {
                    showFatalError(
                        "No Party Event ID was received. Connect this widget to a button on the Party Events detail page."
                    );
                }
            }
        }, 8000);
    }

    function getQueryEventId() {
        var params = new URLSearchParams(window.location.search);
        return String(params.get("event_id") || "").trim();
    }

    function startFromPageData(pageData) {
        var candidate =
            pageData.EntityId ||
            pageData.EntityID ||
            pageData.RecordID ||
            pageData.record_id ||
            pageData.id ||
            "";

        if (Array.isArray(candidate)) {
            candidate = candidate.length > 0 ? candidate[0] : "";
        }

        candidate = String(candidate || "").trim();

        if (!candidate) {
            candidate = getQueryEventId();
        }

        if (!candidate) {
            showFatalError(
                "Zoho opened the widget without an Event ID. The button must be a detail-page button in Party Events."
            );
            return;
        }

        startWithEventId(candidate);
    }

    function startWithEventId(eventId) {
        if (state.started && state.eventId === eventId) {
            return;
        }

        state.started = true;
        state.eventId = eventId;
        state.eventName = "Event";
        state.page = 1;
        state.search = "";
        state.records = [];
        state.moreRecords = false;
        state.selected.clear();
        state.views.clear();
        state.activeView = null;
        state.fallbackDirectories = new Map();
        state.registrationIds = new Map();
        state.eventContext = null;
        state.statusFilters.families = "";
        state.statusFilters.patients = "";
        state.statusFilters.volunteers = "";
        elements.searchInput.value = "";
        populateStatusFilter();
        state.statusRequests = new Set();
        refreshStatuses(MODULES.families, state.statusRequests);
        refreshStatuses(MODULES.volunteers, state.statusRequests);
        clearNotice();
        loadPage();
    }

    function statusSource(tab) {
        return tab === "patients" ? MODULES.families : MODULES[tab];
    }

    async function refreshStatuses(config, pending) {
        pending.add(config);
        try {
            var response = await withTimeout(
                ZOHO.CRM.META.getFields({ Entity: config.entity }), 5000,
                config.statusLabel + " lookup timed out."
            );
            if (state.statusRequests !== pending) {
                return;
            }
            var body = response.data || response;
            var fields = Array.isArray(body) ? body : body.fields;
            var field = fields.find(function (item) { return item.api_name === config.statusField; });
            var options = field.pick_list_values.filter(function (item) {
                return (!item.type || item.type === "used") && item.actual_value &&
                    item.actual_value !== "-None-" && item.display_value !== "-None-";
            }).sort(function (a, b) {
                return a.sequence_number - b.sequence_number;
            }).map(function (item) {
                // CRM can return either the original value or its renamed display label.
                var value = item.actual_value;
                var label = item.display_value || value;
                return { label: label, values: value === label ? [value] : [value, label] };
            });
            if (options.length) {
                config.statuses = options;
            }
        } catch (error) {
            // Keep the last known options available when metadata is unavailable.
        } finally {
            pending.delete(config);
            if (state.statusRequests === pending) {
                if (statusSource(state.activeTab) === config) {
                    populateStatusFilter();
                    updateControls();
                    if (!state.loading && state.records.length) {
                        renderTable();
                    }
                }
            }
        }
    }

    function withTimeout(promise, milliseconds, message) {
        return new Promise(function (resolve, reject) {
            var finished = false;
            var timer = window.setTimeout(function () {
                if (!finished) {
                    finished = true;
                    reject(new Error(message));
                }
            }, milliseconds);

            Promise.resolve(promise).then(
                function (value) {
                    if (!finished) {
                        finished = true;
                        window.clearTimeout(timer);
                        resolve(value);
                    }
                },
                function (error) {
                    if (!finished) {
                        finished = true;
                        window.clearTimeout(timer);
                        reject(error);
                    }
                }
            );
        });
    }

    function extractRecords(response) {
        var body = response && response.data && !Array.isArray(response.data)
            ? response.data
            : response;
        if (body && body.code && body.code !== "NO_CONTENT" && body.code !== "SUCCESS") {
            throw new Error(body.message || body.code);
        }
        if (Array.isArray(response)) {
            return response;
        }
        if (response && Array.isArray(response.data)) {
            return response.data;
        }
        if (response && response.data && Array.isArray(response.data.data)) {
            return response.data.data;
        }
        return [];
    }

    function responseHasMore(response, records, pageSize) {
        if (!records.length) {
            return false;
        }
        if (response && response.info && response.info.more_records !== undefined) {
            return response.info.more_records === true;
        }
        if (
            response &&
            response.data &&
            response.data.info &&
            response.data.info.more_records !== undefined
        ) {
            return response.data.info.more_records === true;
        }
        return records.length === pageSize;
    }

    function loadEventContext(eventId) {
        if (state.eventContext) {
            return state.eventContext;
        }
        var pending = Promise.all([
            withTimeout(
                ZOHO.CRM.API.getRecord({ Entity: EVENT_MODULE, RecordID: eventId }),
                REQUEST_TIMEOUT_MS,
                "Zoho took too long while loading the Event."
            ),
            loadRegistrationsForEvent(eventId)
        ]).then(function (results) {
            var eventRecord = extractRecords(results[0])[0];
            if (!eventRecord) {
                throw new Error("Event record was not found.");
            }
            return { name: String(eventRecord.Name || "Event"), registrationIds: results[1] };
        });
        state.eventContext = pending;
        pending.catch(function () {
            if (state.eventContext === pending) {
                state.eventContext = null;
            }
        });
        return pending;
    }

    async function readRegistrationPages(fetchPage) {
        var records = [];
        var firstIds = new Set();
        for (var page = 1; page <= MAX_API_PAGES; page += 1) {
            var response = await withTimeout(fetchPage(String(page)), REQUEST_TIMEOUT_MS,
                "Zoho took too long while loading existing registrations.");
            var batch = extractRecords(response);
            if (batch.length) {
                if (!batch[0].id || firstIds.has(batch[0].id)) {
                    throw new Error("Zoho returned an incomplete registration list.");
                }
                firstIds.add(batch[0].id);
                records = records.concat(batch);
            }
            if (!responseHasMore(response, batch, API_PAGE_SIZE)) {
                return records;
            }
        }
        throw new Error("Unable to verify all existing registrations.");
    }

    async function loadRegistrationsForEvent(eventId) {
        var registrations;
        try {
            registrations = await readRegistrationPages(function (page) {
                return ZOHO.CRM.API.searchRecord({
                    Entity: REGISTRATION_MODULE,
                    Type: "criteria",
                    Query: "(Event:equals:" + eventId + ")",
                    page: page,
                    per_page: String(API_PAGE_SIZE)
                });
            });
        } catch (searchError) {
            registrations = await readRegistrationPages(function (page) {
                return ZOHO.CRM.API.getRelatedRecords({
                    Entity: EVENT_MODULE, RecordID: eventId, RelatedList: "Event_Registration",
                    page: page, per_page: String(API_PAGE_SIZE)
                });
            });
        }

        var registrationIds = new Map();

        registrations.forEach(function (registration) {
            var registrationId = String(registration.id || "");

            if (registration.Patient && registration.Patient.id) {
                registrationIds.set(
                    selectionKey("patients", registration.Patient.id),
                    registrationId
                );
            }

            if (registration.Volunteer && registration.Volunteer.id) {
                registrationIds.set(
                    selectionKey("volunteers", registration.Volunteer.id),
                    registrationId
                );
            }

            if (
                registration.Family &&
                registration.Family.id &&
                !registration.Patient &&
                !registration.Volunteer
            ) {
                registrationIds.set(
                    selectionKey("families", registration.Family.id),
                    registrationId
                );
            }
        });
        return registrationIds;
    }

    function cachedRequest(cache, key, fetchValue) {
        if (!cache.has(key)) {
            cache.set(key, Promise.resolve().then(fetchValue).catch(function (error) {
                cache.delete(key);
                throw error;
            }));
        }
        return cache.get(key);
    }

    function getDirectoryView(tabName) {
        var search = state.search;
        var status = selectedStatusOption(tabName);
        var key = JSON.stringify([tabName, search, state.statusFilters[tabName]]);
        if (!state.views.has(key)) {
            var config = MODULES[tabName];
            var from = null;
            // Use the literal filter below for names or picklist values with query syntax.
            var safeLiteral = /^[\p{L}\p{M}\p{N} .-]*$/u;
            if (typeof ZOHO.CRM.API.coql === "function" && safeLiteral.test(search) &&
                (!status || status.values.every(function (value) { return safeLiteral.test(value); }))) {
                var conditions = [];
                if (search) {
                    conditions.push("(Name like '%" + search + "%')");
                }
                if (status) {
                    var values = status.values.map(function (value) { return "'" + value + "'"; });
                    conditions.push("(" + config.statusField + " in (" + values.join(",") + "))");
                }
                from = " from " + config.entity + " where " +
                    (conditions.length ? conditions.join(" and ") : "id is not null");
            }
            state.views.set(key, {
                tabName: tabName, search: search.toLowerCase(), status: status, from: from,
                pages: new Map(), total: null, countRequested: false
            });
        }
        return state.views.get(key);
    }

    function queryDirectory(sql) {
        return withTimeout(
            ZOHO.CRM.API.coql({ select_query: sql }), REQUEST_TIMEOUT_MS,
            "Zoho took too long while loading the attendee list."
        );
    }

    async function getModulePage(tabName, page, size) {
        var response = await withTimeout(
            ZOHO.CRM.API.getAllRecords({
                Entity: MODULES[tabName].entity, page: String(page), per_page: String(size)
            }),
            REQUEST_TIMEOUT_MS, "Zoho took too long while loading " + tabLabel(tabName) + "."
        );
        var records = extractRecords(response);
        return { records: records, more: responseHasMore(response, records, size) };
    }

    function getFallbackDirectory(tab, directories) {
        return cachedRequest(directories, tab, async function () {
            var all = [];
            for (var number = 1; number <= MAX_API_PAGES; number += 1) {
                var result = await getModulePage(tab, number, API_PAGE_SIZE);
                all = all.concat(result.records);
                if (!result.more) {
                    return all;
                }
            }
            throw new Error("Unable to search the complete " + tabLabel(tab) + " list.");
        });
    }

    // Without COQL, getAllRecords only supplies the family lookup. Join by ID
    // once per directory instead of fetching a separate record for every patient.
    async function attachFamilyStatuses(records, directories, required) {
        if (!records.length) {
            return;
        }
        var byId;
        try {
            byId = await cachedRequest(directories, "familyStatuses", async function () {
                var families = await getFallbackDirectory("families", directories);
                return new Map(families.map(function (family) {
                    return [String(family.id), family.Family_Status];
                }));
            });
        } catch (error) {
            if (required) {
                throw new Error("Unable to load linked family statuses. Please retry the filter.");
            }
            return; // Keep unfiltered patients accessible if family access is restricted.
        }
        records.forEach(function (record) {
            var familyId = record.Family && record.Family.id;
            record[MODULES.patients.statusField] = familyId ? byId.get(String(familyId)) : null;
        });
    }

    async function loadDirectoryPage(view, page, directories) {
        var tab = view.tabName;
        var config = MODULES[tab];
        var offset = (page - 1) * PAGE_SIZE;
        if (view.from) {
            try {
                var response = await queryDirectory("select " + config.fields + view.from +
                    " order by id desc limit " + offset + ", " + PAGE_SIZE);
                var records = extractRecords(response);
                // Zoho sometimes omits the joined value when the same field is in WHERE.
                // These results already matched the selected family status on the server.
                if (tab === "patients" && view.status) {
                    records.forEach(function (record) {
                        if (record.Family && !record[config.statusField]) {
                            record[config.statusField] = view.status.label;
                        }
                    });
                }
                return { records: records, more: responseHasMore(response, records, PAGE_SIZE) };
            } catch (error) {
                // Some CRM profiles can list records but cannot use the query API.
                view.from = null;
            }
        }
        if (!view.search && !view.status) {
            var result = await getModulePage(tab, page, PAGE_SIZE);
            if (tab === "patients") {
                await attachFamilyStatuses(result.records, directories, false);
            }
            return result;
        }

        var directory = await getFallbackDirectory(tab, directories);
        if (tab === "patients") {
            await attachFamilyStatuses(directory, directories, !!view.status);
        }
        var matches = directory.filter(function (record) {
            var name = String(record.Name || "").toLowerCase();
            var status = String(record[config.statusField] || "").trim().toLowerCase();
            return name.indexOf(view.search) !== -1 && (!view.status || view.status.values.some(
                function (value) { return value.toLowerCase() === status; }
            ));
        });
        view.total = matches.length;
        return { records: matches.slice(offset, offset + PAGE_SIZE), more: offset + PAGE_SIZE < matches.length };
    }

    function loadDirectoryCount(view) {
        if (!view.from || view.total !== null || view.countRequested) {
            return;
        }
        view.countRequested = true;
        queryDirectory("select COUNT(id)" + view.from).then(function (response) {
            var row = extractRecords(response)[0];
            if (row && row["COUNT(id)"] != null) {
                view.total = Number(row["COUNT(id)"]);
                if (state.activeView === view) {
                    updateControls();
                }
            }
        }).catch(function () {
            // A total is optional. The page response controls Next and Previous.
        });
    }

    function normalizeRecord(tabName, record) {
        var normalized = {
            id: String(record.id || ""),
            Name: String(record.Name || ""),
            moduleStatus: String(record[MODULES[tabName].statusField] || "")
        };

        var key = selectionKey(tabName, normalized.id);
        normalized.registrationId = String(state.registrationIds.get(key) || "");
        normalized.alreadyRegistered = normalized.registrationId !== "";

        if (tabName === "families") {
            normalized.Email = String(record.Email || "");
            normalized.Primary_Phone = String(record.Primary_Phone || "");
        } else if (tabName === "patients") {
            normalized.Date_of_Birth = record.Date_of_Birth || "";
            normalized.Age =
                record.Age === null || record.Age === undefined ? "" : record.Age;
            normalized.familyName =
                record.Family && record.Family.name ? String(record.Family.name) : "";
            normalized.familyId =
                record.Family && record.Family.id ? String(record.Family.id) : "";
        }

        if (normalized.alreadyRegistered) {
            state.selected.delete(key);
        }

        return normalized;
    }

    async function loadPage(preserveNotice) {
        if (!state.eventId || state.saving || state.removing) {
            return;
        }

        var requestNumber = state.requestNumber + 1;
        state.requestNumber = requestNumber;
        var tab = state.activeTab;
        var page = state.page;
        var view = getDirectoryView(tab);
        var directories = state.fallbackDirectories;
        state.activeView = view;
        state.loading = true;
        state.records = [];
        state.moreRecords = false;

        if (preserveNotice !== true) {
            clearNotice();
        }

        render();

        try {
            var results = await Promise.all([
                loadEventContext(state.eventId),
                cachedRequest(view.pages, page, function () {
                    return loadDirectoryPage(view, page, directories);
                })
            ]);
            if (requestNumber !== state.requestNumber) {
                return;
            }
            state.eventName = results[0].name;
            state.registrationIds = results[0].registrationIds;
            var directoryPage = results[1];
            state.records = directoryPage.records.map(function (row) { return normalizeRecord(tab, row); });
            state.moreRecords = directoryPage.more;
            if (!directoryPage.more) {
                view.total = (page - 1) * PAGE_SIZE + state.records.length;
            }
            state.loading = false;
            render();
            loadDirectoryCount(view);
        } catch (error) {
            if (requestNumber !== state.requestNumber) {
                return;
            }

            console.error("Event Registration sandbox load error:", error);
            state.loading = false;
            state.records = [];
            state.moreRecords = false;
            render(errorMessage(error));
        }
    }

    function selectedStatusOption(tabName) {
        var selected = state.statusFilters[tabName];
        if (!selected) {
            return null;
        }

        var options = statusSource(tabName).statuses;
        for (var index = 0; index < options.length; index += 1) {
            if (options[index].label === selected) {
                return options[index];
            }
        }
        return null;
    }

    function errorMessage(error) {
        if (error && error.message) {
            return String(error.message);
        }
        if (typeof error === "string") {
            return error;
        }
        return "Unable to load records.";
    }

    function changeTab(tabName) {
        if (
            state.saving ||
            state.removing ||
            tabName === state.activeTab ||
            ["families", "patients", "volunteers"].indexOf(tabName) === -1
        ) {
            return;
        }

        state.activeTab = tabName;
        state.page = 1;
        state.search = "";
        state.records = [];
        state.moreRecords = false;
        elements.searchInput.value = "";
        populateStatusFilter();

        loadPage();
    }

    function populateStatusFilter() {
        if (!elements.statusFilter) {
            return;
        }

        var config = statusSource(state.activeTab);
        elements.statusFilter.textContent = "";

        var allOption = document.createElement("option");
        allOption.value = "";
        allOption.textContent = "All " + config.statusLabel + "es";
        elements.statusFilter.appendChild(allOption);

        config.statuses.forEach(function (status) {
            var option = document.createElement("option");
            option.value = status.label;
            option.textContent = status.label;
            elements.statusFilter.appendChild(option);
        });

        elements.statusFilter.value = state.statusFilters[state.activeTab] || "";
    }

    function applySearch() {
        if (state.saving || state.removing || !state.eventId) {
            return;
        }

        state.search = String(elements.searchInput.value || "").trim();
        state.page = 1;
        loadPage();
    }

    function clearSearch() {
        if (state.saving || state.removing || !state.eventId) {
            return;
        }

        elements.searchInput.value = "";

        if (state.search === "" && state.page === 1) {
            elements.searchInput.focus();
            return;
        }

        state.search = "";
        state.page = 1;
        loadPage();
    }

    function previousPage() {
        if (state.loading || state.saving || state.removing || state.page <= 1) {
            return;
        }
        state.page -= 1;
        loadPage();
    }

    function nextPage() {
        if (state.loading || state.saving || state.removing || !state.moreRecords) {
            return;
        }
        state.page += 1;
        loadPage();
    }

    function selectionKey(kind, recordId) {
        return kind + ":" + String(recordId);
    }

    function toggleSelection(record, checked) {
        var key = selectionKey(state.activeTab, record.id);

        if (record.alreadyRegistered) {
            state.selected.delete(key);
        } else if (checked) {
            state.selected.set(key, {
                kind: state.activeTab,
                record: record
            });
        } else {
            state.selected.delete(key);
        }

        updateControls();
    }

    function selectCurrentPage() {
        if (state.loading || state.saving || state.removing) {
            return;
        }

        state.records.forEach(function (record) {
            if (!record.alreadyRegistered) {
                var key = selectionKey(state.activeTab, record.id);
                state.selected.set(key, {
                    kind: state.activeTab,
                    record: record
                });
            }
        });

        renderTable();
        updateControls();
    }

    function clearSelection() {
        if (state.saving || state.removing) {
            return;
        }
        state.selected.clear();
        renderTable();
        updateControls();
    }

    function createCell(row, value, className) {
        var cell = document.createElement("td");
        if (className) {
            cell.className = className;
        }
        cell.textContent = value === null || value === undefined ? "" : String(value);
        if (className === "name-column") {
            cell.title = cell.textContent;
        }
        row.appendChild(cell);
        return cell;
    }

    function appendHeader(labels) {
        var row = document.createElement("tr");

        labels.forEach(function (label, index) {
            var cell = document.createElement("th");
            cell.scope = "col";
            cell.textContent = label;

            if (index === 0) {
                cell.className = "checkbox-column";
            } else if (label === "Action") {
                cell.className = "action-column";
            }

            if (
                label === "Patient Name" ||
                label === "Volunteer Name" ||
                label === "Family Name"
            ) {
                cell.classList.add("name-column");
            } else if (label === "DOB") {
                cell.classList.add("dob-column");
            } else if (label === "Age") {
                cell.classList.add("age-column");
            } else if (label === "Family") {
                cell.classList.add("family-column");
            } else if (
                label === "Family Status" ||
                label === "Volunteer Status"
            ) {
                cell.classList.add("module-status-column");
            } else if (label === "Registration") {
                cell.classList.add("registration-column");
            }

            row.appendChild(cell);
        });

        elements.tableHead.appendChild(row);
    }

    function appendRegistrationCell(row, alreadyRegistered) {
        var cell = document.createElement("td");
        cell.className = "registration-column";

        var badge = document.createElement("span");
        badge.className = alreadyRegistered
            ? "badge badge-registered"
            : "badge badge-available";
        badge.textContent = alreadyRegistered ? "Already Registered" : "Available";

        cell.appendChild(badge);
        row.appendChild(cell);
    }

    function appendActionCell(row, record) {
        var cell = document.createElement("td");
        cell.className = "action-column";

        if (record.alreadyRegistered && record.registrationId) {
            var removeButton = document.createElement("button");
            var isRemovingThisRecord =
                state.removing &&
                state.removingRegistrationId === record.registrationId;

            removeButton.type = "button";
            removeButton.className = "button button-danger button-small";
            removeButton.textContent = isRemovingThisRecord ? "Removing…" : "Remove";
            removeButton.disabled = state.loading || state.saving || state.removing;
            removeButton.setAttribute(
                "aria-label",
                "Remove " + (record.Name || "record") + " from this event"
            );
            removeButton.addEventListener("click", function () {
                removeRegistration(record);
            });
            cell.appendChild(removeButton);
        }

        row.appendChild(cell);
    }

    function appendRecordRow(record) {
        var row = document.createElement("tr");
        var key = selectionKey(state.activeTab, record.id);

        if (record.alreadyRegistered) {
            row.className = "registered-row";
        }

        var checkboxCell = document.createElement("td");
        checkboxCell.className = "checkbox-column";

        var checkbox = document.createElement("input");
        checkbox.type = "checkbox";
        checkbox.checked = state.selected.has(key);
        checkbox.disabled =
            record.alreadyRegistered ||
            state.loading ||
            state.saving ||
            state.removing;
        checkbox.setAttribute(
            "aria-label",
            "Select " + (record.Name || "record")
        );
        checkbox.addEventListener("change", function () {
            toggleSelection(record, checkbox.checked);
        });

        checkboxCell.appendChild(checkbox);
        row.appendChild(checkboxCell);

        if (state.activeTab === "families") {
            createCell(row, record.Name, "name-column");
            createCell(row, record.Email || "", "email-column");
            createCell(row, record.Primary_Phone || "", "phone-column");
        } else if (state.activeTab === "patients") {
            createCell(row, record.Name, "name-column");
            createCell(row, record.Date_of_Birth || "", "dob-column");
            createCell(
                row,
                record.Age === null || record.Age === undefined ? "" : record.Age,
                "age-column"
            );
            createCell(row, record.familyName || "", "family-column");
        } else {
            createCell(row, record.Name, "name-column");
        }

        var status = statusSource(state.activeTab).statuses.find(function (option) {
            return option.values.indexOf(record.moduleStatus) !== -1;
        });
        createCell(row, status ? status.label : record.moduleStatus || "—", "module-status-column");
        appendRegistrationCell(row, record.alreadyRegistered);
        appendActionCell(row, record);
        elements.tableBody.appendChild(row);
    }

    function renderTable() {
        elements.tableHead.textContent = "";
        elements.tableBody.textContent = "";

        // Explicit pixel column widths prevent the browser from squeezing cell
        // contents together inside Zoho's narrow popup iframe.
        var widths = {
            families: [44, 190, 240, 145, 170, 145, 90],
            patients: [44, 190, 100, 55, 180, 170, 145, 90],
            volunteers: [44, 220, 180, 145, 90]
        }[state.activeTab];
        var table = elements.tableBody.closest("table");
        var oldColgroup = table.querySelector("colgroup");
        if (oldColgroup) {
            oldColgroup.remove();
        }
        var colgroup = document.createElement("colgroup");
        widths.forEach(function (width) {
            var col = document.createElement("col");
            col.style.width = width + "px";
            colgroup.appendChild(col);
        });
        table.insertBefore(colgroup, table.firstChild);
        var totalWidth = widths.reduce(function (total, width) {
            return total + width;
        }, 0);
        table.style.width = totalWidth + "px";
        table.style.minWidth = totalWidth + "px";
        table.style.tableLayout = "fixed";

        if (state.activeTab === "families") {
            appendHeader([
                "Add",
                "Family Name",
                "Email",
                "Primary Phone",
                "Family Status",
                "Registration",
                "Action"
            ]);
        } else if (state.activeTab === "patients") {
            appendHeader([
                "Add",
                "Patient Name",
                "DOB",
                "Age",
                "Family",
                "Family Status",
                "Registration",
                "Action"
            ]);
        } else {
            appendHeader([
                "Add",
                "Volunteer Name",
                "Volunteer Status",
                "Registration",
                "Action"
            ]);
        }

        state.records.forEach(appendRecordRow);
    }

    function render(loadError) {
        elements.app.setAttribute(
            "aria-busy",
            state.loading || state.saving || state.removing ? "true" : "false"
        );

        elements.eventName.textContent = state.eventId
            ? state.eventName
            : "Connecting to Zoho CRM…";

        elements.tabButtons.forEach(function (button) {
            var isActive = button.getAttribute("data-tab") === state.activeTab;
            button.classList.toggle("active", isActive);
            button.setAttribute("aria-selected", isActive ? "true" : "false");
        });

        var labels = {
            families: "Search families by name…",
            patients: "Search patients / siblings by name…",
            volunteers: "Search volunteers by name…"
        };

        elements.searchInput.placeholder = labels[state.activeTab];
        elements.pageLabel.textContent = "Page " + state.page;

        elements.loadingState.hidden = !state.loading;
        elements.errorState.hidden = !loadError;
        elements.emptyState.hidden =
            state.loading || !!loadError || state.records.length > 0;
        elements.tableContainer.hidden =
            state.loading || !!loadError || state.records.length === 0;

        if (state.loading) {
            elements.loadingText.textContent =
                "Loading " + tabLabel(state.activeTab).toLowerCase() + "…";
        }

        if (loadError) {
            elements.errorMessage.textContent = loadError;
        }

        if (!state.loading && !loadError && state.records.length === 0) {
            var hasFilter =
                !!state.search || !!state.statusFilters[state.activeTab];
            elements.emptyMessage.textContent = hasFilter
                ? "No records match the current search and status filter."
                : "No records found.";
        }

        if (!state.loading && !loadError && state.records.length > 0) {
            renderTable();
        }

        updateControls();
    }

    function tabLabel(tabName) {
        if (tabName === "families") {
            return "Families";
        }
        if (tabName === "volunteers") {
            return "Volunteers";
        }
        return "Patients / Siblings";
    }

    function updateControls() {
        var busy = state.loading || state.saving || state.removing;
        var selectedCount = state.selected.size;
        var availableCount = state.records.filter(function (record) {
            return !record.alreadyRegistered;
        }).length;

        var total = state.activeView && state.activeView.total;
        elements.resultSummary.textContent = state.loading
            ? "Loading page " + state.page + "…"
            : (total != null ? total + " matching record(s) • " : "") +
              state.records.length +
              " shown on page " +
              state.page;

        elements.selectionSummary.textContent = selectedCount + " selected";
        elements.selectPageButton.disabled = busy || availableCount === 0;
        elements.clearSelectionButton.disabled =
            state.saving || state.removing || selectedCount === 0;
        elements.searchInput.disabled =
            state.saving || state.removing || !state.eventId;
        elements.statusFilter.disabled =
            state.saving || state.removing || state.loading || !state.eventId ||
            state.statusRequests.has(statusSource(state.activeTab));
        elements.previousButton.disabled = busy || state.page <= 1;
        elements.nextButton.disabled = busy || !state.moreRecords;
        elements.saveButton.disabled =
            busy || selectedCount === 0 || !state.eventId;
        elements.doneButton.disabled = state.saving || state.removing;
        elements.saveButton.textContent = state.saving
            ? "Adding Registrations…"
            : "Add Selected to Event";

        elements.tabButtons.forEach(function (button) {
            button.disabled = state.saving || state.removing || !state.eventId;
        });
    }

    function buildRegistration(selectedItem) {
        var source = selectedItem.record;
        var registration = {
            Name: source.Name + " - " + state.eventName,
            Event: { id: state.eventId },
            Registration_Status: "Registered"
        };

        if (selectedItem.kind === "families") {
            registration.Type = "Family";
            registration.Family = { id: String(source.id) };
        } else if (selectedItem.kind === "patients") {
            registration.Type = "Sibling/ Patient";
            registration.Patient = { id: String(source.id) };
            if (source.familyId) {
                registration.Family = { id: String(source.familyId) };
            }
        } else if (selectedItem.kind === "volunteers") {
            registration.Type = "Volunteer";
            registration.Volunteer = { id: String(source.id) };
        }

        return registration;
    }

    function responseResults(response) {
        if (Array.isArray(response)) {
            return response;
        }
        if (response && Array.isArray(response.data)) {
            return response.data;
        }
        if (response && response.data && Array.isArray(response.data.data)) {
            return response.data.data;
        }
        if (response && (response.status || response.code)) {
            return [response];
        }
        return [];
    }

    function isSuccessfulResult(result) {
        return (
            !!result &&
            (String(result.status || "").toLowerCase() === "success" ||
                String(result.code || "").toUpperCase() === "SUCCESS")
        );
    }

    function markRegistrationState(kind, recordId, registrationId) {
        var key = selectionKey(kind, recordId);
        var registered = !!registrationId;

        if (registered) {
            state.registrationIds.set(key, String(registrationId));
        } else {
            state.registrationIds.delete(key);
        }
    }

    async function removeRegistration(record) {
        if (
            state.loading ||
            state.saving ||
            state.removing ||
            !record.alreadyRegistered ||
            !record.registrationId
        ) {
            return;
        }

        var confirmed = window.confirm(
            "Remove \"" +
                record.Name +
                "\" from \"" +
                state.eventName +
                "\"?\n\nThis deletes only the Event Registration record."
        );

        if (!confirmed) {
            return;
        }

        state.removing = true;
        state.removingRegistrationId = record.registrationId;
        clearNotice();
        renderTable();
        updateControls();

        try {
            var response = await withTimeout(
                ZOHO.CRM.API.deleteRecord({
                    Entity: REGISTRATION_MODULE,
                    RecordID: record.registrationId
                }),
                REQUEST_TIMEOUT_MS,
                "Zoho took longer than 20 seconds while removing the registration."
            );

            var results = responseResults(response);

            if (!isSuccessfulResult(results[0])) {
                var resultMessage =
                    results[0] && (results[0].message || results[0].code);
                throw new Error(
                    resultMessage || "Zoho did not delete the registration."
                );
            }

            markRegistrationState(state.activeTab, record.id, "");
            state.selected.delete(selectionKey(state.activeTab, record.id));
            showNotice(record.Name + " was removed from the event.", "success");
        } catch (error) {
            console.error("Event Registration remove error:", error);
            showNotice(
                "Unable to remove registration: " + errorMessage(error),
                "error"
            );
        }

        state.removing = false;
        state.removingRegistrationId = "";
        loadPage(true);
    }

    async function saveRegistrations() {
        if (
            state.saving ||
            state.removing ||
            state.loading ||
            state.selected.size === 0
        ) {
            return;
        }

        var selectedEntries = Array.from(state.selected.entries());
        var successfulKeys = [];
        var failures = [];

        state.saving = true;
        clearNotice();
        updateControls();

        try {
            for (
                var start = 0;
                start < selectedEntries.length;
                start += SAVE_BATCH_SIZE
            ) {
                var entryBatch = selectedEntries.slice(
                    start,
                    start + SAVE_BATCH_SIZE
                );
                var recordBatch = entryBatch.map(function (entry) {
                    return buildRegistration(entry[1]);
                });

                var response = await withTimeout(
                    ZOHO.CRM.API.insertRecord({
                        Entity: REGISTRATION_MODULE,
                        APIData: recordBatch,
                        Trigger: ["workflow"]
                    }),
                    REQUEST_TIMEOUT_MS,
                    "Zoho took longer than 20 seconds while saving."
                );

                var results = responseResults(response);

                entryBatch.forEach(function (entry, index) {
                    var result = results[index];

                    if (isSuccessfulResult(result)) {
                        successfulKeys.push(entry[0]);

                        var registrationId =
                            result &&
                            result.details &&
                            result.details.id
                                ? String(result.details.id)
                                : "";

                        markRegistrationState(
                            entry[1].kind,
                            entry[1].record.id,
                            registrationId
                        );
                    } else {
                        failures.push(
                            result || { message: "No result returned" }
                        );
                    }
                });
            }

            if (failures.length > 0) {
                console.error(
                    "Event Registration sandbox save failures:",
                    failures
                );
                showNotice(
                    successfulKeys.length +
                        " created; " +
                        failures.length +
                        " failed.",
                    "warning"
                );
            } else {
                showNotice(
                    successfulKeys.length + " registration(s) created.",
                    "success"
                );
            }
        } catch (error) {
            console.error("Event Registration sandbox save error:", error);
            showNotice(
                "Unable to create registrations: " + errorMessage(error),
                "error"
            );
        }

        successfulKeys.forEach(function (key) {
            state.selected.delete(key);
        });
        state.saving = false;
        loadPage(true);
    }

    function showNotice(message, type) {
        elements.notice.textContent = message;
        elements.notice.className = "notice " + (type || "");
    }

    function clearNotice() {
        showNotice("", "");
    }

    function showFatalError(message) {
        state.started = false;
        state.loading = false;
        state.records = [];
        state.moreRecords = false;
        render(message);
    }

    function closeWidget() {
        if (state.saving || state.removing) {
            return;
        }

        if (
            window.ZOHO &&
            ZOHO.CRM &&
            ZOHO.CRM.UI &&
            ZOHO.CRM.UI.Popup &&
            typeof ZOHO.CRM.UI.Popup.closeReload === "function"
        ) {
            ZOHO.CRM.UI.Popup.closeReload();
        }
    }

    initialize();
}());
