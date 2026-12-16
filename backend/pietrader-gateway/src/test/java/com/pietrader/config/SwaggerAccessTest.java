package com.pietrader.config;

import com.pietrader.broker.angel.AngelSessionManager;
import com.pietrader.broker.angel.AngelWebSocketClient;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.autoconfigure.web.servlet.AutoConfigureMockMvc;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.data.redis.core.StringRedisTemplate;
import org.springframework.http.MediaType;
import org.springframework.test.context.ActiveProfiles;
import org.springframework.test.context.TestPropertySource;
import org.springframework.test.context.bean.override.mockito.MockitoBean;
import org.springframework.test.web.servlet.MockMvc;

import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

/** The whole application, with its real Swagger pages. */
@SpringBootTest
@AutoConfigureMockMvc
@ActiveProfiles("test")
@TestPropertySource(properties = "pie.docs.public=true")
class SwaggerAccessTest {

    @MockitoBean StringRedisTemplate redis;
    @MockitoBean AngelWebSocketClient webSocket;
    @MockitoBean AngelSessionManager session;
    @Autowired MockMvc mvc;

    @Test
    void the_pages_open_but_calls_still_need_a_token() throws Exception {
        mvc.perform(get("/swagger-ui.html")).andExpect(status().is3xxRedirection());
        mvc.perform(get("/swagger-ui/index.html")).andExpect(status().isOk());
        mvc.perform(get("/api-docs/swagger-config")).andExpect(status().isOk());
        mvc.perform(get("/api-docs")).andExpect(status().isOk())
            .andExpect(jsonPath("$.components.securitySchemes.token.scheme").value("bearer"))
            .andExpect(jsonPath("$.components.schemas.LoginRequest.properties.clientCode").exists())
            .andExpect(jsonPath("$.components.schemas.LoginRequest.properties.pin").exists())
            .andExpect(jsonPath("$.components.schemas.LoginRequest.properties.totp").exists());

        mvc.perform(post("/api/broker/login").contentType(MediaType.APPLICATION_JSON).content("{}"))
            .andExpect(status().isUnauthorized());
        mvc.perform(get("/api/broker/status")).andExpect(status().isUnauthorized());
        mvc.perform(get("/actuator/env")).andExpect(status().isUnauthorized());
    }
}
