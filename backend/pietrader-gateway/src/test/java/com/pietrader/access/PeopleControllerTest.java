package com.pietrader.access;

import java.util.List;

import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.autoconfigure.web.servlet.WebMvcTest;
import org.springframework.context.annotation.Import;
import org.springframework.http.HttpStatus;
import org.springframework.http.MediaType;
import org.springframework.security.core.authority.SimpleGrantedAuthority;
import org.springframework.security.oauth2.jwt.JwtDecoder;
import org.springframework.test.context.ActiveProfiles;
import org.springframework.test.context.bean.override.mockito.MockitoBean;
import org.springframework.test.web.servlet.MockMvc;
import org.springframework.test.web.servlet.request.MockHttpServletRequestBuilder;
import org.springframework.test.web.servlet.request.RequestPostProcessor;

import com.pietrader.config.SecurityConfig;

import static org.mockito.ArgumentMatchers.any;
import static org.mockito.Mockito.doThrow;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.verifyNoInteractions;
import static org.mockito.Mockito.when;
import static org.springframework.security.test.web.servlet.request.SecurityMockMvcRequestPostProcessors.jwt;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.delete;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.patch;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

@WebMvcTest(controllers = PeopleController.class)
@Import(SecurityConfig.class)
@ActiveProfiles("test")
@DisplayName("PeopleController — only the owner manages people")
class PeopleControllerTest {

    @Autowired MockMvc mvc;
    @MockitoBean PeopleService people;
    @MockitoBean JwtDecoder jwtDecoder;

    private static RequestPostProcessor as(String... permissions) {
        return jwt().jwt(j -> j.claim("email", "Owner@Example.com"))
            .authorities(List.of(permissions).stream().map(p -> new SimpleGrantedAuthority("PERM_" + p)).toArray(SimpleGrantedAuthority[]::new));
    }

    private static MockHttpServletRequestBuilder json(MockHttpServletRequestBuilder request, String body) {
        return request.contentType(MediaType.APPLICATION_JSON).content(body);
    }

    @Test
    void everyAdminRouteNeedsTheOwnerRole() throws Exception {
        for (var route : List.of(get("/api/admin/people"), json(post("/api/admin/people"), "{\"email\":\"a@b.in\",\"role\":\"QA\"}"),
            json(patch("/api/admin/people/a@b.in"), "{}"), delete("/api/admin/people/a@b.in"), json(patch("/api/admin/settings"), "{}"))) {
            mvc.perform(route).andExpect(status().isUnauthorized());
            mvc.perform(route.with(as("trader.read", "trader.ops", "trader.manual", "access.check"))).andExpect(status().isForbidden());
        }
        verifyNoInteractions(people);
    }

    @Test
    void theAccessQuestionIsForTheWebsiteOnly() throws Exception {
        when(people.accessOf("a@b.in")).thenReturn(new PeopleService.Access(true, false, false));
        mvc.perform(get("/api/access/a@b.in").with(as("trader.read", "trader.admin"))).andExpect(status().isForbidden());
        mvc.perform(get("/api/access/a@b.in").with(as("access.check"))).andExpect(status().isOk())
            .andExpect(jsonPath("$.mayRegister").value(true)).andExpect(jsonPath("$.mayConnectBroker").value(false));
    }

    @Test
    void theOwnerFromTheTokenIsRecordedNotOneFromTheRequest() throws Exception {
        when(people.add(any(), any(), any())).thenReturn(new PeopleService.Added(false));
        mvc.perform(json(post("/api/admin/people"), "{\"email\":\"dev@b.in\",\"role\":\"DEVELOPER\"}").with(as("trader.admin"))).andExpect(status().isOk());
        verify(people).add("dev@b.in", MemberRole.DEVELOPER, "owner@example.com");
    }

    @Test
    void mistakesGetAReadableAnswer() throws Exception {
        mvc.perform(json(post("/api/admin/people"), "{\"email\":\"dev@b.in\"}").with(as("trader.admin")))
            .andExpect(status().isBadRequest()).andExpect(jsonPath("$.error").value("Choose a role."));
        mvc.perform(json(post("/api/admin/people"), "{\"email\":\"dev@b.in\",\"role\":\"OWNER\"}").with(as("trader.admin")))
            .andExpect(status().isBadRequest()).andExpect(jsonPath("$.error").exists());
        doThrow(new AccessException(HttpStatus.SERVICE_UNAVAILABLE, "Keycloak did not answer")).when(people).remove(any(), any());
        mvc.perform(delete("/api/admin/people/dev@b.in").with(as("trader.admin")))
            .andExpect(status().isServiceUnavailable()).andExpect(jsonPath("$.error").value("Keycloak did not answer"));
    }
}
